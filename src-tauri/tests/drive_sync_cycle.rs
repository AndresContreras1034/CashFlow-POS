//! Ciclo completo de la sincronización por carpeta: activar, detectar, entregar,
//! importar, confirmar (mover), publicar hacia el celular y limpiar el
//! historial. Usa la jornada firmada de `tests/data` y una carpeta temporal.
//!
//! Es la única prueba de este binario: cambia `LOCALAPPDATA` para que la bandeja
//! de entrada del escáner no sea la de la app instalada.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use pos_lib::modules::{
    drive_sync::{
        cleanup, publish,
        service::{self, DriveAck, DriveFile},
    },
    sales::{
        workday_devices::{self, PairDeviceDto},
        workday_import::{import_workday_sales, WorkdaySalesImportReport},
    },
};
use serde_json::Value;
use sqlx::PgPool;

/// (código, precio, unidades que descuentan las ventas de la jornada firmada).
const PRODUCTS: [(&str, i64, i32); 3] = [
    ("7700000000012", 5_500, 3),
    ("7700000000043", 4_200, 7),
    ("7700000000067", 2_600, 10),
];
const STOCK: i32 = 100;

fn signed_days() -> Vec<Value> {
    let path = format!(
        "{}/tests/data/jornada-firmada-celular.json",
        env!("CARGO_MANIFEST_DIR")
    );
    let file: Value = serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap();
    file["workdays"].as_array().unwrap().clone()
}

async fn seed(pool: &PgPool) {
    let category_id: i32 =
        sqlx::query_scalar("INSERT INTO categories (name) VALUES ('dulces') RETURNING id")
            .fetch_one(pool)
            .await
            .unwrap();
    for (barcode, price, _) in PRODUCTS {
        let product_id: i32 = sqlx::query_scalar(
            "INSERT INTO products (category_id, name) VALUES ($1, $2) RETURNING id",
        )
        .bind(category_id)
        .bind(format!("Producto {barcode}"))
        .fetch_one(pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO product_variants (product_id, attributes, barcode, price, stock)
             VALUES ($1, '{}'::jsonb, $2, $3, $4)",
        )
        .bind(product_id)
        .bind(barcode)
        .bind(price)
        .bind(STOCK)
        .execute(pool)
        .await
        .unwrap();
    }
    sqlx::query("INSERT INTO field_workers (id, name) VALUES ('w1', 'Andrés Ñuste')")
        .execute(pool)
        .await
        .unwrap();
}

/// Lo que hace el celular: dejar su archivo en `jornadas/<vendedor>/`.
fn phone_drops(sync: &Path, name: &str, bytes: &[u8]) -> PathBuf {
    let path = sync.join("jornadas").join("w1").join(name);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(&path, bytes).unwrap();
    path
}

/// Dos ciclos: el primero ve el archivo, el segundo comprueba que está quieto.
async fn scan_twice(pool: &PgPool) -> Vec<DriveFile> {
    service::scan_once(None, pool).await.unwrap();
    service::scan_once(None, pool).await.unwrap();
    service::fetch_new(pool).await.unwrap()
}

async fn confirm(pool: &PgPool, file: &DriveFile, outcome: &str, export_id: Option<String>) {
    let results = service::ack(
        pool,
        vec![DriveAck {
            relative_path: file.relative_path.clone(),
            sha256: file.sha256.clone(),
            outcome: outcome.to_string(),
            reason: (outcome != "processed").then(|| "motivo de prueba".to_string()),
            export_ids: export_id.map(|id| vec![id]),
        }],
    )
    .await
    .unwrap();
    assert!(results.iter().all(|r| r.ok), "{results:?}");
}

async fn import(pool: &PgPool, file: &DriveFile) -> WorkdaySalesImportReport {
    let value: Value = serde_json::from_str(&file.raw).unwrap();
    import_workday_sales(pool, value).await.unwrap()
}

fn files_under(dir: &Path) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    entries
        .flatten()
        .flat_map(|entry| {
            let path = entry.path();
            if path.is_dir() {
                files_under(&path)
            } else {
                vec![path]
            }
        })
        .collect()
}

fn age(path: &Path, days: u64) {
    fs::File::options()
        .write(true)
        .open(path)
        .unwrap()
        .set_modified(SystemTime::now() - Duration::from_secs(days * 86_400))
        .unwrap();
}

async fn published(pool: &PgPool, sync: &Path, target: &str) -> Value {
    let path: String =
        sqlx::query_scalar("SELECT relative_path FROM drive_publish_targets WHERE target = $1")
            .bind(target)
            .fetch_one(pool)
            .await
            .unwrap();
    serde_json::from_slice(&fs::read(sync.join(path)).unwrap()).unwrap()
}

#[sqlx::test(migrations = "./migrations")]
async fn a_workday_travels_from_the_phone_folder_back_to_the_phone(pool: PgPool) {
    let work = std::env::temp_dir().join(format!("cashflow-ciclo-{}", uuid::Uuid::new_v4()));
    let drive = work.join("drive");
    fs::create_dir_all(&drive).unwrap();
    std::env::set_var("LOCALAPPDATA", work.join("local"));
    let sync = drive.join("CashFlow-Sync");
    seed(&pool).await;

    // 1. Activar Drive crea las carpetas y exige firma.
    let status = service::set_root(&pool, Some(drive.to_string_lossy().into_owned()))
        .await
        .unwrap();
    assert!(sync.join("jornadas").is_dir() && sync.join("procesadas").is_dir());
    assert!(status.ready == 0 && status.errors == 0);
    let required: bool =
        sqlx::query_scalar("SELECT require_signature FROM workday_sync_policy WHERE id = 1")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert!(required, "al activar Drive se exige firma");

    // 2. Llega la jornada: no se entrega hasta que lleva un ciclo sin cambiar.
    let days = signed_days();
    let first = serde_json::to_vec(&days[0]).unwrap();
    let dropped = phone_drops(&sync, "Jornada_w1_dia1.json", &first);
    phone_drops(&sync, "Perfil_w1.json", b"{}");
    assert_eq!(service::scan_once(None, &pool).await.unwrap().ready, 0);
    assert_eq!(service::scan_once(None, &pool).await.unwrap().ready, 1);
    let files = service::fetch_new(&pool).await.unwrap();
    assert_eq!(files.len(), 1);
    assert_eq!(files[0].relative_path, "jornadas/w1/Jornada_w1_dia1.json");

    // 3. Sin vincular no se importa: queda como error, en su sitio y pendiente.
    let value: Value = serde_json::from_str(&files[0].raw).unwrap();
    assert!(import_workday_sales(&pool, value.clone()).await.is_err());
    confirm(&pool, &files[0], "error", None).await;
    assert!(dropped.is_file());
    assert_eq!(service::status(&pool).await.unwrap().errors, 1);

    // 4. Vinculado, se importa y al confirmar pasa a `procesadas/`.
    let inspection = workday_devices::inspect(&pool, value).await.unwrap();
    workday_devices::pair_device(
        &pool,
        PairDeviceDto {
            device_id: inspection.device_id.unwrap(),
            public_key: inspection.public_key.unwrap(),
            label: Some("Celular de prueba".into()),
        },
    )
    .await
    .unwrap();
    let files = service::fetch_new(&pool).await.unwrap();
    assert_eq!(files.len(), 1, "el error se vuelve a ofrecer");
    let report = import(&pool, &files[0]).await;
    assert!(report.signed && report.rejected.is_empty());
    confirm(
        &pool,
        &files[0],
        "processed",
        Some(report.export_id.clone()),
    )
    .await;
    assert!(!dropped.exists());
    assert_eq!(files_under(&sync.join("procesadas")).len(), 1);
    assert!(service::fetch_new(&pool).await.unwrap().is_empty());

    // 5. El segundo día, y el primero reenviado: el repetido no se ofrece.
    let second = serde_json::to_vec(&days[1]).unwrap();
    phone_drops(&sync, "Jornada_w1_dia2.json", &second);
    phone_drops(&sync, "Jornada_w1_dia1.json", &first);
    let files = scan_twice(&pool).await;
    assert_eq!(
        files.len(),
        1,
        "{:?}",
        files.iter().map(|f| &f.file_name).collect::<Vec<_>>()
    );
    assert_eq!(files[0].file_name, "Jornada_w1_dia2.json");
    let report = import(&pool, &files[0]).await;
    assert!(report.rejected.is_empty());
    confirm(
        &pool,
        &files[0],
        "processed",
        Some(report.export_id.clone()),
    )
    .await;
    fs::remove_file(sync.join("jornadas/w1/Jornada_w1_dia1.json")).unwrap();

    // 6. Un archivo ajeno se rechaza: se aparta con su motivo.
    phone_drops(&sync, "Jornada_w1_mala.json", br#"{"no":"es una jornada"}"#);
    let files = scan_twice(&pool).await;
    assert_eq!(files.len(), 1);
    confirm(&pool, &files[0], "rejected", None).await;
    let rejected = files_under(&sync.join("rechazadas"));
    assert_eq!(rejected.len(), 2, "{rejected:?}");
    assert!(files_under(&sync.join("jornadas"))
        .iter()
        .all(|p| p.ends_with("Perfil_w1.json")));

    // 7. Vuelta al celular: inventario descontado, del vendedor y configuración.
    let report = publish::publish_all(&pool, "prueba").await.unwrap();
    assert!(report.errors.is_empty(), "{:?}", report.errors);
    for target in ["general", "vendor:w1"] {
        let inventory = published(&pool, &sync, target).await;
        let products = inventory["products"].as_array().unwrap();
        for (barcode, _, sold) in PRODUCTS {
            let product = products.iter().find(|p| p["barcode"] == barcode).unwrap();
            assert_eq!(product["stock"], STOCK - sold, "{target} {barcode}");
        }
        assert_eq!(
            inventory["applied_shift_ids"].as_array().unwrap().len(),
            2,
            "{target}"
        );
    }
    assert_eq!(
        published(&pool, &sync, "setup:w1").await["worker"]["id"],
        "w1"
    );
    // Sin cambios, no reescribe nada.
    let again = publish::publish_all(&pool, "prueba").await.unwrap();
    assert!(again.published.is_empty(), "{:?}", again.published);

    // 8. Limpieza: lo viejo del historial se borra; lo reciente se queda.
    assert_eq!(cleanup::run(&pool).await.unwrap().deleted, 0);
    for dir in ["procesadas", "rechazadas"] {
        for path in files_under(&sync.join(dir)) {
            age(&path, 100);
        }
    }
    let report = cleanup::run(&pool).await.unwrap();
    assert_eq!(
        (report.deleted, report.kept_unverified),
        (4, 0),
        "{:?}",
        report.errors
    );
    assert!(files_under(&sync.join("procesadas")).is_empty());
    assert!(!files_under(&sync.join("inventario")).is_empty());

    let status = service::status(&pool).await.unwrap();
    assert_eq!(
        (
            status.ready,
            status.errors,
            status.processed,
            status.rejected
        ),
        (0, 0, 2, 1)
    );
    let _ = fs::remove_dir_all(work);
}
