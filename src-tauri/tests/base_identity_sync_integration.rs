//! Sincronización celular ↔ PC: identidad de la base (102), códigos que no se repiten, inventario manual
//! con sus marcas y fiados que solo existen si su venta existe.

use pos_lib::modules::drive_sync::publish::stamped_inventory;
use pos_lib::modules::inventory::{dto::CreateVariantDto, service as inventory};
use pos_lib::modules::sales::workday_import::{dismiss_sale, import_workday_sales, retry_import, WorkdayImportError};
use serde_json::{json, Value};
use sqlx::PgPool;

const PRICE: i64 = 100_000;

async fn product(pool: &PgPool, name: &str) -> i32 {
    let found: Option<i32> = sqlx::query_scalar("SELECT id FROM categories WHERE name = 'prueba'").fetch_optional(pool).await.unwrap();
    let category = match found {
        Some(id) => id,
        None => sqlx::query_scalar("INSERT INTO categories (name) VALUES ('prueba') RETURNING id").fetch_one(pool).await.unwrap(),
    };
    sqlx::query_scalar("INSERT INTO products (category_id, name) VALUES ($1, $2) RETURNING id")
        .bind(category)
        .bind(name)
        .fetch_one(pool)
        .await
        .unwrap()
}

async fn variant(pool: &PgPool, name: &str, sku: Option<&str>, barcode: Option<&str>) -> Result<i32, String> {
    let product_id = product(pool, name).await;
    let dto: CreateVariantDto = serde_json::from_value(json!({
        "product_id": product_id, "attributes": {}, "sku": sku, "barcode": barcode,
        "price": PRICE, "stock": 10, "allow_negative": true,
    }))
    .unwrap();
    inventory::create_variant(pool, dto).await.map(|v| v.id).map_err(|e| e.to_string())
}

async fn base_id(pool: &PgPool) -> String {
    sqlx::query_scalar("SELECT base_id::TEXT FROM database_identity").fetch_one(pool).await.unwrap()
}

async fn count(pool: &PgPool, table: &str) -> i64 {
    sqlx::query_scalar(&format!("SELECT COUNT(*) FROM {table}")).fetch_one(pool).await.unwrap()
}

fn workday(tag: &str, sales: Value) -> Value {
    json!({
        "schema_version": 1,
        "export_id": format!("exp-bi-{tag}"),
        "exported_at": "2026-12-22T18:00:00-05:00",
        "source": { "application": "CashFlow-POS", "device_id": "movil-w1" },
        "worker": { "id": "w1", "name": "Andrés Rojas" },
        "route": null,
        "shift": {
            "id": format!("shift-bi-{tag}"), "opened_at": "2026-12-22T09:00:00-05:00",
            "closed_at": "2026-12-22T17:00:00-05:00", "timezone": "America/Bogota",
            "start_location": null, "end_location": null, "breaks": []
        },
        "cash": null, "customers_registered": [], "visits": [], "sales": sales
    })
}

/// Venta totalmente fiada (sin pagos) de una unidad.
fn credit_sale(id: &str, barcode: &str) -> Value {
    json!({ "id": id, "invoice": format!("W1-{id}"), "created_at": "2026-12-22T10:00:00-05:00", "status": "completed",
        "subtotal": PRICE, "discount": 0, "tax": 0, "total": PRICE,
        "items": [{ "barcode": barcode, "name": "Gomitas", "quantity": 1, "unit_price": PRICE, "discount": 0, "tax": 0, "subtotal": PRICE }],
        "payments": [] })
}

fn fiado(sale_id: &str) -> Value {
    json!({ "id": format!("c-{sale_id}"), "saleId": sale_id, "storeName": "Tienda La Esquina", "date": "2026-12-22", "amount": PRICE })
}

fn abono(sale_id: &str) -> Value {
    json!({ "id": format!("p-{sale_id}"), "creditId": format!("c-{sale_id}"), "amount": 40_000, "method": "cash",
            "paidAt": "2026-12-22T11:00:00-05:00" })
}

#[sqlx::test(migrations = "./migrations")]
async fn a_workday_from_another_database_imports_nothing(pool: PgPool) {
    variant(&pool, "Gomitas", None, Some("7700000000043")).await.unwrap();
    let mut file = workday("otra", json!([credit_sale("s-1", "7700000000043")]));
    file["creditSales"] = json!([fiado("s-1")]);
    file["base_id"] = json!("9c000000-0000-4000-8000-000000000000");
    let error = import_workday_sales(&pool, file.clone()).await.unwrap_err();
    assert!(matches!(error, WorkdayImportError::OtherDatabase), "{error:?}");
    assert_eq!(error.to_string(), "Esta jornada es de otra base de datos (código JOR-BASE)");
    for table in ["sales", "fiados", "workday_sales_imports"] {
        assert_eq!(count(&pool, table).await, 0, "{table}");
    }
    file["base_id"] = json!(7);
    assert!(import_workday_sales(&pool, file).await.is_err());
}

#[sqlx::test(migrations = "./migrations")]
async fn own_or_missing_base_id_imports_and_resending_with_it_is_the_same_export(pool: PgPool) {
    variant(&pool, "Gomitas", None, Some("7700000000043")).await.unwrap();
    let mut file = workday("mismo", json!([credit_sale("s-1", "7700000000043")]));
    file["creditSales"] = json!([fiado("s-1")]);
    assert_eq!(import_workday_sales(&pool, file.clone()).await.unwrap().imported.len(), 1);
    // El celular se actualiza y reenvía la misma jornada, ahora con `base_id`.
    file["base_id"] = json!(base_id(&pool).await.to_uppercase());
    let again = import_workday_sales(&pool, file).await.unwrap();
    assert!(again.replayed);
    assert_eq!((count(&pool, "sales").await, count(&pool, "fiados").await), (1, 1));
}

#[sqlx::test(migrations = "./migrations")]
async fn inventory_carries_identity_and_order_marks(pool: PgPool) {
    let first = stamped_inventory(&pool).await.unwrap();
    let second = stamped_inventory(&pool).await.unwrap();
    assert_eq!(first["base_id"], json!(base_id(&pool).await));
    assert!(second["snapshot_seq"].as_i64().unwrap() > first["snapshot_seq"].as_i64().unwrap());
    assert!(first["generated_at"].as_str().is_some());
}

#[sqlx::test(migrations = "./migrations")]
async fn a_rejected_credit_sale_creates_no_debt_until_the_retry_brings_it_exactly_once(pool: PgPool) {
    let mut file = workday("reintento", json!([credit_sale("s-1", "7700000000043")]));
    file["creditSales"] = json!([fiado("s-1")]);
    file["creditPayments"] = json!([abono("s-1")]);
    let report = import_workday_sales(&pool, file.clone()).await.unwrap();
    assert_eq!((report.imported.len(), report.rejected.len()), (0, 1), "{report:?}");
    assert!(report.rejected[0].retryable, "{report:?}");
    assert_eq!((count(&pool, "fiados").await, count(&pool, "fiado_payments").await), (0, 0));

    // Se crea el producto y se reintenta, dos veces.
    variant(&pool, "Gomitas", None, Some("7700000000043")).await.unwrap();
    let report = retry_import(&pool, "movil-w1", "exp-bi-reintento").await.unwrap();
    assert_eq!(report.imported.len(), 1, "{report:?}");
    import_workday_sales(&pool, file).await.unwrap();
    assert_eq!(count(&pool, "fiados").await, 1);
    assert_eq!(count(&pool, "fiado_payments").await, 1);
    assert_eq!(count(&pool, "fiado_import_rejections").await, 0);
}

#[sqlx::test(migrations = "./migrations")]
async fn dismissing_leaves_no_orphan_debt_but_never_drops_a_collected_payment(pool: PgPool) {
    let mut file = workday("descarta", json!([credit_sale("s-1", "999"), credit_sale("s-2", "998")]));
    file["creditSales"] = json!([fiado("s-1"), fiado("s-2")]);
    import_workday_sales(&pool, file).await.unwrap();
    assert_eq!(count(&pool, "fiados").await, 0);
    // Deudas que dejó la versión anterior (la venta nunca entró); la segunda ya tiene un abono.
    for sale in ["s-1", "s-2"] {
        sqlx::query(
            "INSERT INTO fiados (origin, device_id, source_credit_id, store_name, source_sale_id, credit_date, total)
             VALUES ('movil', 'movil-w1', 'c-' || $1, 'Tienda', $1, '2026-12-22', 100000)",
        )
        .bind(sale)
        .execute(&pool)
        .await
        .unwrap();
    }
    sqlx::query("INSERT INTO fiado_payments (fiado_id, amount, paid_at) SELECT id, 40000, NOW() FROM fiados WHERE source_sale_id = 's-2'")
        .execute(&pool)
        .await
        .unwrap();
    for sale in ["s-1", "s-2"] {
        dismiss_sale(&pool, "movil-w1", "exp-bi-descarta", sale, "ya se anotó a mano").await.unwrap();
    }
    let states: Vec<(String, String)> =
        sqlx::query_as("SELECT source_sale_id, status FROM fiados ORDER BY source_sale_id").fetch_all(&pool).await.unwrap();
    assert_eq!(states, vec![("s-1".to_string(), "voided".to_string()), ("s-2".to_string(), "active".to_string())]);
    assert_eq!(count(&pool, "fiado_payments").await, 1);
}

#[sqlx::test(migrations = "./migrations")]
async fn codes_are_trimmed_on_create_and_cannot_repeat_across_variants(pool: PgPool) {
    let a = variant(&pool, "A", Some("  ABC "), Some("  770 ")).await.unwrap();
    let (sku, barcode): (String, String) = sqlx::query_as("SELECT sku, barcode FROM product_variants WHERE id = $1")
        .bind(a)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!((sku.as_str(), barcode.as_str()), ("ABC", "770"));
    // «» no ocupa el código: dos variantes sin código de barras.
    for name in ["B", "C"] {
        let id = variant(&pool, name, None, Some("  ")).await.unwrap();
        let barcode: Option<String> = sqlx::query_scalar("SELECT barcode FROM product_variants WHERE id = $1")
            .bind(id)
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(barcode, None);
    }
    for (sku, barcode) in [(Some("770"), None), (None, Some("ABC")), (None, Some(" 770 ")), (Some(" ABC"), None)] {
        assert!(variant(&pool, "D", sku, barcode).await.is_err(), "{sku:?} {barcode:?}");
    }
    // La misma variante puede usar su código en ambos campos.
    assert!(variant(&pool, "E", Some("555"), Some("555")).await.is_ok());
}

#[sqlx::test(migrations = "./migrations")]
async fn legacy_duplicates_can_still_be_edited(pool: PgPool) {
    sqlx::query("ALTER TABLE product_variants DISABLE TRIGGER trg_variant_code_unique_across").execute(&pool).await.unwrap();
    let a = variant(&pool, "A", Some("X1"), None).await.unwrap();
    variant(&pool, "B", None, Some("X1")).await.unwrap();
    sqlx::query("ALTER TABLE product_variants ENABLE TRIGGER trg_variant_code_unique_across").execute(&pool).await.unwrap();
    // Guardar la ficha sin cambiar el código (aunque se reescriba) sigue funcionando.
    sqlx::query("UPDATE product_variants SET sku = sku, barcode = barcode, price = 5 WHERE id = $1").bind(a).execute(&pool).await.unwrap();
}

#[sqlx::test(migrations = "./migrations")]
async fn internal_barcodes_start_on_a_random_block_and_stay_valid(pool: PgPool) {
    let code = inventory::generate_internal_barcode(&pool).await.unwrap();
    assert_eq!(code.len(), 13);
    let sequence: i64 = code[2..12].parse().unwrap();
    assert!(sequence >= 1_000_000 && sequence % 1_000_000 == 0, "{code}");
    let check = pos_lib::modules::inventory::barcode::ean13_check_digit(&code[..12]).unwrap();
    assert_eq!(check.to_string(), code[12..]);
}
