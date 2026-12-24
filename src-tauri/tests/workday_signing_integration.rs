//! Firma de jornadas, celulares vinculados y revisión de precios.
//! Cada test usa una base temporal con las migraciones del repositorio.

use ed25519_dalek::{Signer, SigningKey};
use pos_lib::modules::sales::{
    workday_devices::{self, PairDeviceDto},
    workday_import::{import_workday_sales, inventory_snapshot},
};
use serde_json::{json, Value};
use sqlx::PgPool;

const BARCODE: &str = "7700000000043";
const PRICE: i64 = 420_000;

async fn seed(pool: &PgPool, stock: i32) -> i32 {
    let category_id: i32 =
        sqlx::query_scalar("INSERT INTO categories (name) VALUES ('dulces') RETURNING id")
            .fetch_one(pool)
            .await
            .unwrap();
    let product_id: i32 = sqlx::query_scalar(
        "INSERT INTO products (category_id, name) VALUES ($1, 'Gomitas Trululu 80 g') RETURNING id",
    )
    .bind(category_id)
    .fetch_one(pool)
    .await
    .unwrap();
    sqlx::query_scalar(
        "INSERT INTO product_variants (product_id, attributes, barcode, price, stock)
         VALUES ($1, '{}'::jsonb, $2, $3, $4) RETURNING id",
    )
    .bind(product_id)
    .bind(BARCODE)
    .bind(PRICE)
    .bind(stock)
    .fetch_one(pool)
    .await
    .unwrap()
}

/// Una tienda nueva (sin documento), una venta de 2 unidades sin IVA calculado.
fn workday() -> Value {
    let total = PRICE * 2;
    json!({
        "schema_version": 1,
        "export_id": "exp-shift-w1-20261209-1",
        "exported_at": "2026-12-09T18:00:00-05:00",
        "source": { "application": "CashFlow-POS", "device_id": "movil-w1" },
        "worker": { "id": "w1", "name": "Andrés Rojas" },
        "route": null,
        "shift": {
            "id": "shift-w1-20261209-1",
            "opened_at": "2026-12-09T09:00:00-05:00",
            "closed_at": "2026-12-09T09:01:00-05:00",
            "timezone": "America/Bogota",
            "start_location": null,
            "end_location": null,
            "breaks": []
        },
        "cash": null,
        "customers_registered": [{
            "key": "local:store-1",
            "registered_at": "2026-12-09T09:00:00-05:00",
            "name": "Tienda La Esquina",
            "document_type": null,
            "document_number": null,
            "phone": null,
            "email": null,
            "address": "Calle 4",
            "city": "La Mesa",
            "location": { "latitude": 4.63, "longitude": -74.45 },
            "created_by_worker_id": "w1"
        }],
        "visits": [{
            "id": "visit-1",
            "sequence": 1,
            "planned_stop": null,
            "customer_key": "local:store-1",
            "customer_name": "Tienda La Esquina",
            "arrived_at": "2026-12-09T09:00:00-05:00",
            "departed_at": null,
            "checkin_method": "manual",
            "location": null,
            "outcome": "invoiced",
            "no_sale_reason": null,
            "notes": null
        }],
        "sales": [{
            "id": "sale-1",
            "invoice": "W1-1",
            "visit_id": "visit-1",
            "customer_key": "local:store-1",
            "created_at": "2026-12-09T09:00:00-05:00",
            "observations": null,
            "status": "completed",
            "subtotal": total,
            "discount": 0,
            "tax": 0,
            "total": total,
            "items": [{
                "barcode": BARCODE, "name": "Gomitas Trululu 80 g", "quantity": 2,
                "unit_price": PRICE, "discount": 0, "tax": 0, "subtotal": total
            }],
            "payments": [{ "method": "cash", "amount": total }]
        }],
        "summary": { "visits_count": 1, "sales_count": 1, "sales_total": total }
    })
}

fn sign(seed: u8, payload: &Value) -> Value {
    let key = SigningKey::from_bytes(&[seed; 32]);
    let text = payload.to_string();
    json!({
        "format": "cashflow-signed-workday",
        "format_version": 1,
        "algorithm": "ed25519",
        "public_key": hex::encode(key.verifying_key().to_bytes()),
        "signature": hex::encode(key.sign(text.as_bytes()).to_bytes()),
        "payload": text,
    })
}

fn public_key(seed: u8) -> String {
    hex::encode(
        SigningKey::from_bytes(&[seed; 32])
            .verifying_key()
            .to_bytes(),
    )
}

async fn pair(pool: &PgPool, seed: u8) {
    workday_devices::pair_device(
        pool,
        PairDeviceDto {
            device_id: "movil-w1".into(),
            public_key: public_key(seed),
            label: Some("Celular de Andrés".into()),
        },
    )
    .await
    .unwrap();
}

#[sqlx::test(migrations = "./migrations")]
async fn unsigned_files_are_accepted_until_the_policy_requires_signature(pool: PgPool) {
    seed(&pool, 10).await;
    workday_devices::set_require_signature(&pool, true)
        .await
        .unwrap();
    let error = import_workday_sales(&pool, workday())
        .await
        .unwrap_err()
        .to_string();
    assert!(error.contains("exige jornadas firmadas"), "{error}");

    workday_devices::set_require_signature(&pool, false)
        .await
        .unwrap();
    let report = import_workday_sales(&pool, workday()).await.unwrap();
    assert_eq!(report.imported.len(), 1);
    assert!(!report.signed);
    let status: String = sqlx::query_scalar("SELECT signature_status FROM workday_sales_imports")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(status, "unsigned");
}

#[sqlx::test(migrations = "./migrations")]
async fn signed_files_need_a_paired_device_with_the_same_key(pool: PgPool) {
    seed(&pool, 10).await;
    workday_devices::set_require_signature(&pool, true)
        .await
        .unwrap();

    // Sin vincular: rechazado, y la vista previa muestra la huella.
    let error = import_workday_sales(&pool, sign(7, &workday()))
        .await
        .unwrap_err()
        .to_string();
    assert!(error.contains("no está vinculado"), "{error}");
    let preview = workday_devices::inspect(&pool, sign(7, &workday()))
        .await
        .unwrap();
    assert!(preview.signed && !preview.accepted);
    assert_eq!(preview.public_key.as_deref(), Some(public_key(7).as_str()));

    pair(&pool, 7).await;

    // Alterado después de firmar: rechazado.
    let mut tampered = sign(7, &workday());
    let text = tampered["payload"]
        .as_str()
        .unwrap()
        .replace("\"quantity\":2", "\"quantity\":1");
    tampered["payload"] = json!(text);
    assert!(import_workday_sales(&pool, tampered)
        .await
        .unwrap_err()
        .to_string()
        .contains("modificado"));

    // Firmado con otra clave: rechazado.
    let error = import_workday_sales(&pool, sign(8, &workday()))
        .await
        .unwrap_err()
        .to_string();
    assert!(error.contains("no corresponde"), "{error}");

    // Firmado por el celular vinculado: entra.
    let report = import_workday_sales(&pool, sign(7, &workday()))
        .await
        .unwrap();
    assert!(report.signed);
    assert_eq!(report.imported.len(), 1);
    assert!(report.device_fingerprint.is_some());

    // Revocado: ya no entra nada nuevo de ese celular.
    workday_devices::revoke_device(&pool, "movil-w1")
        .await
        .unwrap();
    let mut next = workday();
    next["export_id"] = json!("exp-otra");
    let error = import_workday_sales(&pool, sign(7, &next))
        .await
        .unwrap_err()
        .to_string();
    assert!(error.contains("revocado"), "{error}");

    let audited: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM audit_events WHERE action IN ('device_pair', 'device_revoke', 'sync_policy')",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(audited, 3);
}

#[sqlx::test(migrations = "./migrations")]
async fn prices_are_checked_against_the_inventory_sent_to_the_phone(pool: PgPool) {
    let variant_id = seed(&pool, 10).await;
    let snapshot = inventory_snapshot(&pool).await.unwrap();
    // El mismo catálogo conserva el mismo id.
    assert_eq!(
        inventory_snapshot(&pool).await.unwrap().snapshot_id,
        snapshot.snapshot_id
    );

    // Después de enviar el inventario, el precio sube en el PC.
    sqlx::query("UPDATE product_variants SET price = price + 1000 WHERE id = $1")
        .bind(variant_id)
        .execute(&pool)
        .await
        .unwrap();

    // Vendido al precio que tenía el celular: sin alerta.
    let mut on_snapshot = workday();
    on_snapshot["catalog_snapshot_id"] = json!(snapshot.snapshot_id.to_string());
    let report = import_workday_sales(&pool, on_snapshot).await.unwrap();
    assert_eq!(report.price_reference.as_deref(), Some("snapshot"));
    assert!(report.price_warnings.is_empty());

    // Sin snapshot: se compara contra el catálogo actual y aparece la diferencia.
    let mut without = workday();
    without["export_id"] = json!("exp-sin-snapshot");
    without["sales"][0]["id"] = json!("sale-2");
    without["sales"][0]["invoice"] = json!("W1-2");
    let report = import_workday_sales(&pool, without).await.unwrap();
    assert_eq!(report.price_reference.as_deref(), Some("current_catalog"));
    assert_eq!(report.price_warnings.len(), 1);
    assert_eq!(report.price_warnings[0].expected_price, Some(PRICE + 1000));
    assert_eq!(report.price_warnings[0].received_price, PRICE);
    assert!(report.price_warnings[0].product_name.as_deref().is_some_and(|name| !name.is_empty()), "el aviso trae el nombre del producto, no solo el código de barras");
}

/// Un vendedor creado solo porque su celular dejó un Perfil_<ID>.json (register_phone) y un
/// celular nuevo que firma con su propia clave NO pueden importar nada hasta que el
/// administrador vincule el celular; ya vinculado, sigue importando sin pedir nada más.
#[sqlx::test(migrations = "./migrations")]
async fn a_phone_registered_worker_cannot_import_until_the_device_is_paired(pool: PgPool) {
    seed(&pool, 10).await;
    assert!(
        pos_lib::modules::field_team::service::register_phone(&pool, "w1", "Andrés Rojas")
            .await
            .unwrap()
    );

    // Celular nuevo, firma con clave propia: la vista previa lo marca sin vincular y no se importa.
    let preview = workday_devices::inspect(&pool, sign(9, &workday()))
        .await
        .unwrap();
    assert!(preview.signed && !preview.accepted);
    assert_eq!(preview.device_status, Some(workday_devices::DeviceStatus::Unpaired));
    let error = import_workday_sales(&pool, sign(9, &workday()))
        .await
        .unwrap_err()
        .to_string();
    assert!(error.contains("no está vinculado"), "{error}");
    let imported: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM workday_sales_imports")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(imported, 0);

    // Tras vincular, entra; y el mismo celular ya vinculado sigue entrando solo.
    pair(&pool, 9).await;
    let report = import_workday_sales(&pool, sign(9, &workday()))
        .await
        .unwrap();
    assert_eq!(report.imported.len(), 1);
    let mut next = workday();
    next["export_id"] = json!("exp-siguiente");
    next["sales"][0]["id"] = json!("sale-2");
    next["sales"][0]["invoice"] = json!("W1-2");
    let report = import_workday_sales(&pool, sign(9, &next)).await.unwrap();
    assert!(report.signed);
    assert_eq!(report.imported.len(), 1);

    // Otro celular que firma con otra clave el mismo device_id: no coincide, no entra.
    let mut third = workday();
    third["export_id"] = json!("exp-tercera");
    let error = import_workday_sales(&pool, sign(10, &third))
        .await
        .unwrap_err()
        .to_string();
    assert!(error.contains("no corresponde"), "{error}");
}
