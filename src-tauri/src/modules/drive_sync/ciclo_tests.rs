//! Ciclo completo de la sincronización con el servidor falso del script de Drive
//! (`testing.rs`): el celular sube una jornada, el escáner la detecta y la deja en
//! espera, se importa (como hace la pantalla tras «Agregar»), se confirma, se
//! reenvía, se reutiliza el `export_id`, corre la limpieza y se publica.
//!
//! Vive dentro de la librería (y no en `tests/`) porque el servidor falso es
//! `#[cfg(test)]`. Corre con `node scripts/probar-bd.mjs --lib ciclo_tests`.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};
use sqlx::PgPool;

use super::cleanup;
use super::publish;
use super::remote::RemoteScriptTransport;
use super::remote_config::DynTransport;
use super::service::{self, DriveAck};
use super::testing::{fake_script, KEY, SCAN_GATE};
use crate::modules::sales::workday_import::{import_workday_sales, WorkdayImportError};

const BARCODE: &str = "7700000000043";
const PRICE: i64 = 420_000;
type Remote = Arc<Mutex<BTreeMap<String, String>>>;
/// Fecha que el servidor falso da a todos los archivos.
const FAKE_MODIFIED_MS: i64 = 1_700_000_000_000;
const DAY_MS: i64 = 86_400_000;

fn workday(export_id: &str, quantity: i64) -> Value {
    let total = PRICE * quantity;
    json!({
        "schema_version": 1,
        "export_id": export_id,
        "exported_at": "2026-12-09T18:00:00-05:00",
        "source": { "application": "CashFlow-POS", "device_id": "movil-w1" },
        "worker": { "id": "w1", "name": "Andrés Rojas" },
        "route": null,
        "shift": {
            "id": "shift-w1-20261209-1",
            "opened_at": "2026-12-09T09:00:00-05:00",
            "closed_at": "2026-12-09T09:01:00-05:00",
            "timezone": "America/Bogota",
            "start_location": null, "end_location": null, "breaks": []
        },
        "cash": null,
        "customers_registered": [{
            "key": "local:store-1", "registered_at": "2026-12-09T09:00:00-05:00",
            "name": "Tienda La Esquina", "document_type": null, "document_number": null,
            "phone": null, "email": null, "address": "Calle 4", "city": "La Mesa",
            "location": { "latitude": 4.63, "longitude": -74.45 }, "created_by_worker_id": "w1"
        }],
        "visits": [{
            "id": "visit-1", "sequence": 1, "planned_stop": null,
            "customer_key": "local:store-1", "customer_name": "Tienda La Esquina",
            "arrived_at": "2026-12-09T09:00:00-05:00", "departed_at": null,
            "checkin_method": "manual", "location": null, "outcome": "invoiced",
            "no_sale_reason": null, "notes": null
        }],
        "sales": [{
            "id": "sale-1", "invoice": "W1-1", "visit_id": "visit-1",
            "customer_key": "local:store-1", "created_at": "2026-12-09T09:00:00-05:00",
            "observations": null, "status": "completed",
            "subtotal": total, "discount": 0, "tax": 0, "total": total,
            "items": [{
                "barcode": BARCODE, "name": "Gomitas Trululu 80 g", "quantity": quantity,
                "unit_price": PRICE, "discount": 0, "tax": 0, "subtotal": total
            }],
            "payments": [{ "method": "cash", "amount": total }]
        }],
        "summary": { "visits_count": 1, "sales_count": 1, "sales_total": total }
    })
}

async fn seed(pool: &PgPool, url: &str) {
    let category_id: i32 = sqlx::query_scalar("INSERT INTO categories (name) VALUES ('dulces') RETURNING id")
        .fetch_one(pool).await.unwrap();
    let product_id: i32 = sqlx::query_scalar(
        "INSERT INTO products (category_id, name) VALUES ($1, 'Gomitas Trululu 80 g') RETURNING id",
    )
    .bind(category_id).fetch_one(pool).await.unwrap();
    sqlx::query(
        "INSERT INTO product_variants (product_id, attributes, barcode, price, stock)
         VALUES ($1, '{}'::jsonb, $2, $3, 10)",
    )
    .bind(product_id).bind(BARCODE).bind(PRICE).execute(pool).await.unwrap();
    sqlx::query("INSERT INTO field_workers (id, name) VALUES ('w1', 'Andrés Rojas')")
        .execute(pool).await.unwrap();
    // Se guarda la dirección directamente: la clave no pasa por el almacén de Windows en pruebas.
    sqlx::query("UPDATE drive_sync_settings SET remote_url = $1 WHERE id = 1")
        .bind(url).execute(pool).await.unwrap();
}

fn put(files: &Remote, path: &str, value: &Value) {
    files.lock().unwrap().insert(path.to_string(), serde_json::to_string(value).unwrap());
}

fn has(files: &Remote, path: &str) -> bool {
    files.lock().unwrap().contains_key(path)
}

fn keys_under(files: &Remote, prefix: &str) -> Vec<String> {
    files.lock().unwrap().keys().filter(|k| k.starts_with(prefix)).cloned().collect()
}

async fn stock(pool: &PgPool) -> i32 {
    sqlx::query_scalar("SELECT stock FROM product_variants WHERE barcode = $1")
        .bind(BARCODE).fetch_one(pool).await.unwrap()
}

async fn sales(pool: &PgPool) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM sales").fetch_one(pool).await.unwrap()
}

async fn ack(pool: &PgPool, file: &service::DriveFile, outcome: &str, export: Option<&str>) {
    let results = service::ack(
        pool,
        vec![DriveAck {
            relative_path: file.relative_path.clone(),
            sha256: file.sha256.clone(),
            outcome: outcome.to_string(),
            reason: (outcome != "processed").then(|| "motivo de prueba".to_string()),
            export_ids: export.map(|id| vec![id.to_string()]),
        }],
    )
    .await
    .unwrap();
    assert!(results.iter().all(|r| r.ok), "{results:?}");
}

#[sqlx::test(migrations = "./migrations")]
async fn una_jornada_viaja_del_celular_al_pc_y_el_inventario_vuelve(pool: PgPool) {
    // `scan_once` no escanea si otra prueba tiene su candado global: se corre de una en una.
    let _gate = SCAN_GATE.lock().await;
    let (url, files) = fake_script();
    seed(&pool, &url).await;
    let path = "jornadas/w1/Jornada_w1_20261209_ab12cd34.json";
    let original = workday("exp-w1-1", 2);

    // 1. El celular sube la jornada; el escáner la detecta y la deja en espera: NO importa.
    put(&files, path, &original);
    put(&files, "jornadas/w1/Ubicacion_w1.json", &json!({}));
    let status = service::scan_once(None, &pool).await.unwrap();
    assert_eq!((status.ready, status.errors, status.processed), (1, 0, 0));
    assert_eq!(sales(&pool).await, 0, "el escáner no importa");
    assert_eq!(stock(&pool).await, 10);
    assert!(has(&files, path), "sigue en jornadas/ hasta confirmar");
    // Escanear otra vez no duplica el pendiente.
    assert_eq!(service::scan_once(None, &pool).await.unwrap().ready, 1);
    let pending = service::fetch_new(&pool).await.unwrap();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].relative_path, path);

    // 2. «Agregar»: la importación real descuenta; al confirmar pasa a procesadas/.
    let report = import_workday_sales(&pool, serde_json::from_str(&pending[0].raw).unwrap()).await.unwrap();
    assert_eq!((report.imported.len(), report.rejected.len(), report.replayed), (1, 0, false));
    assert_eq!((sales(&pool).await, stock(&pool).await), (1, 8));
    ack(&pool, &pending[0], "processed", Some(&report.export_id)).await;
    assert!(!has(&files, path));
    assert_eq!(keys_under(&files, "procesadas/w1/").len(), 1);
    assert!(service::fetch_new(&pool).await.unwrap().is_empty());

    // 3. Idempotencia: el celular reenvía lo mismo (hasta con otro nombre). No se ofrece y se quita.
    put(&files, path, &original);
    put(&files, "jornadas/w1/Jornada_w1_copia.json", &original);
    let status = service::scan_once(None, &pool).await.unwrap();
    assert_eq!((status.ready, status.processed), (0, 1));
    assert!(!has(&files, path) && !has(&files, "jornadas/w1/Jornada_w1_copia.json"));
    // Aunque se importe de nuevo a mano, es una repetición: nada se duplica.
    let again = import_workday_sales(&pool, original.clone()).await.unwrap();
    assert!(again.replayed);
    assert_eq!((sales(&pool).await, stock(&pool).await), (1, 8));

    // 4. Mismo device_id + export_id con contenido distinto: se ofrece, pero la importación lo rechaza.
    let altered = workday("exp-w1-1", 5);
    put(&files, path, &altered);
    let status = service::scan_once(None, &pool).await.unwrap();
    assert_eq!(status.ready, 1);
    let conflict = service::fetch_new(&pool).await.unwrap();
    assert_eq!(conflict.len(), 1);
    let error = import_workday_sales(&pool, serde_json::from_str(&conflict[0].raw).unwrap()).await.unwrap_err();
    assert!(matches!(error, WorkdayImportError::ExportIdReused { ref export_id } if export_id == "exp-w1-1"), "{error:?}");
    assert_eq!((sales(&pool).await, stock(&pool).await), (1, 8), "no cambió nada");
    ack(&pool, &conflict[0], "rejected", None).await;
    assert!(!has(&files, path));
    assert_eq!(keys_under(&files, "rechazadas/w1/").len(), 2, "archivo + motivo");

    // 5. Limpieza nocturna. Con el historial reciente no se toca nada de jornadas/procesadas/rechazadas.
    put(&files, "jornadas/w1/Jornada_w1_pendiente.json", &workday("exp-w1-9", 1));
    put(&files, "inventario/archivo/Inventario_viejo.json", &json!({}));
    let transport: DynTransport = Arc::new(RemoteScriptTransport::new(url.clone(), KEY).unwrap());
    let before: Vec<String> = keys_under(&files, "");
    let young = cleanup::clean(&pool, &transport, FAKE_MODIFIED_MS + DAY_MS).await.unwrap();
    assert_eq!(young.deleted, 0, "{:?}", young.errors);
    assert_eq!(keys_under(&files, ""), before);
    // Con 120 días encima: solo se va el historial verificado; las jornadas pendientes nunca.
    // El reloj va desde hoy: las procesadas se buscan por la fecha en que la base las guardó.
    let old = cleanup::clean(&pool, &transport, chrono::Utc::now().timestamp_millis() + 120 * DAY_MS).await.unwrap();
    assert!(old.errors.is_empty(), "{:?}", old.errors);
    assert!(has(&files, "jornadas/w1/Jornada_w1_pendiente.json"), "jornadas/ nunca se limpia");
    assert!(!has(&files, "inventario/archivo/Inventario_viejo.json"));
    assert!(keys_under(&files, "rechazadas/w1/").is_empty(), "rechazadas vencidas");
    assert!(keys_under(&files, "procesadas/w1/").is_empty(), "procesada vencida y ya guardada en la base");
    assert_eq!(sales(&pool).await, 1, "la limpieza no toca la base");

    // 6. Publicación: inventario descontado, general y del vendedor, más su configuración; sin cambios no repite.
    let report = publish::publish_all(&pool, "prueba").await.unwrap();
    assert!(report.errors.is_empty(), "{:?}", report.errors);
    for target in ["general", "vendor:w1"] {
        let relative: String = sqlx::query_scalar("SELECT relative_path FROM drive_publish_targets WHERE target = $1")
            .bind(target).fetch_one(&pool).await.unwrap();
        let text = files.lock().unwrap().get(&relative).cloned().unwrap_or_else(|| panic!("falta {relative}"));
        let inventory: Value = serde_json::from_str(&text).unwrap();
        let product = inventory["products"].as_array().unwrap().iter().find(|p| p["barcode"] == BARCODE).unwrap();
        assert_eq!(product["stock"], 8, "{target}");
        assert!(inventory["route_stores"].is_array(), "{target}");
        assert_eq!(inventory["applied_shift_ids"], json!(["shift-w1-20261209-1"]), "{target}");
    }
    assert!(!keys_under(&files, "configuracion/w1/").is_empty());
    assert!(publish::publish_all(&pool, "prueba").await.unwrap().published.is_empty());
}

/// H-08: el inventario lleva su propia marca monotónica (`snapshot_seq`, `generated_at`) que el celular
/// compara en lugar del nombre del archivo; la marca no provoca republicaciones por sí sola.
#[sqlx::test(migrations = "./migrations")]
async fn el_inventario_lleva_su_marca_monotonica_y_la_marca_no_cuenta_como_cambio(pool: PgPool) {
    let _gate = SCAN_GATE.lock().await;
    let (url, files) = fake_script();
    seed(&pool, &url).await;
    let read = |target: &'static str| {
        let files = files.clone();
        let pool = pool.clone();
        async move {
            let relative: String = sqlx::query_scalar("SELECT relative_path FROM drive_publish_targets WHERE target = $1")
                .bind(target).fetch_one(&pool).await.unwrap();
            let text = files.lock().unwrap().get(&relative).cloned().unwrap_or_else(|| panic!("falta {relative}"));
            serde_json::from_str::<Value>(&text).unwrap()
        }
    };
    assert!(publish::publish_all(&pool, "prueba").await.unwrap().errors.is_empty());
    let first = read("vendor:w1").await;
    let seq1 = first["snapshot_seq"].as_i64().expect("snapshot_seq");
    let at1 = chrono::DateTime::parse_from_rfc3339(first["generated_at"].as_str().expect("generated_at")).unwrap();
    assert!(seq1 > 1_700_000_000_000, "arranca en milisegundos del reloj: {seq1}");
    assert_eq!(read("general").await["snapshot_seq"], first["snapshot_seq"]);
    // Identidad de la base (101): va en el inventario de cada vendedor.
    assert_eq!(first["base_id"].as_str().map(str::len), Some(36));
    assert_eq!(read("general").await["base_id"], first["base_id"]);

    // Sin cambios de contenido no se republica (la marca nueva no cuenta como cambio) y el archivo sigue igual.
    assert!(publish::publish_all(&pool, "prueba").await.unwrap().published.is_empty());
    assert_eq!(read("vendor:w1").await["snapshot_seq"].as_i64(), Some(seq1));

    // Cambia el stock: sale un inventario con una marca MAYOR.
    sqlx::query("UPDATE product_variants SET stock = 3 WHERE barcode = $1").bind(BARCODE).execute(&pool).await.unwrap();
    assert!(!publish::publish_all(&pool, "prueba").await.unwrap().published.is_empty());
    let second = read("vendor:w1").await;
    let seq2 = second["snapshot_seq"].as_i64().unwrap();
    assert!(seq2 > seq1, "{seq2} debe ser mayor que {seq1}");
    assert!(chrono::DateTime::parse_from_rfc3339(second["generated_at"].as_str().unwrap()).unwrap() >= at1);

    // Aunque el reloj del PC retroceda (marca guardada en el futuro), la marca nunca baja.
    sqlx::query("UPDATE drive_sync_settings SET snapshot_seq = $1 WHERE id = 1").bind(seq2 + 10_000_000_000_i64).execute(&pool).await.unwrap();
    sqlx::query("UPDATE product_variants SET stock = 2 WHERE barcode = $1").bind(BARCODE).execute(&pool).await.unwrap();
    assert!(!publish::publish_all(&pool, "prueba").await.unwrap().published.is_empty());
    assert_eq!(read("vendor:w1").await["snapshot_seq"].as_i64(), Some(seq2 + 10_000_000_000_i64 + 1));
}
