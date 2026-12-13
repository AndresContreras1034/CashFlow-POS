use pos_lib::modules::sales::workday_import as workday_sales_import;
use serde_json::{json, Value};
use sqlx::PgPool;
use uuid::Uuid;

async fn seed_variant(pool: &PgPool, barcode: &str, price: i64, stock: i32) {
    let suffix = Uuid::new_v4().simple().to_string();
    let category_id: i32 =
        sqlx::query_scalar("INSERT INTO categories (name) VALUES ($1) RETURNING id")
            .bind(format!("import-category-{suffix}"))
            .fetch_one(pool)
            .await
            .unwrap();
    let product_id: i32 =
        sqlx::query_scalar("INSERT INTO products (category_id, name) VALUES ($1, $2) RETURNING id")
            .bind(category_id)
            .bind(format!("import-product-{suffix}"))
            .fetch_one(pool)
            .await
            .unwrap();
    sqlx::query(
        "INSERT INTO product_variants
             (product_id, attributes, barcode, price, stock)
         VALUES ($1, '{}'::JSONB, $2, $3, $4)",
    )
    .bind(product_id)
    .bind(barcode)
    .bind(price)
    .bind(stock)
    .execute(pool)
    .await
    .unwrap();
}

fn sale(id: &str, barcode: &str, total: i64) -> Value {
    json!({
        "id": id,
        "invoice": format!("M-{id}"),
        "visit_id": null,
        "customer_key": null,
        "created_at": "2026-12-06T10:00:00Z",
        "observations": null,
        "status": "completed",
        "subtotal": 10000,
        "discount": 0,
        "tax": 0,
        "total": total,
        "items": [{
            "barcode": barcode,
            "name": "Producto de prueba",
            "quantity": 1,
            "unit_price": 10000,
            "discount": 0,
            "tax": 0,
            "subtotal": 10000
        }],
        "payments": [{ "method": "cash", "amount": 10000 }]
    })
}

fn workday(export_id: &str, sales: Vec<Value>) -> Value {
    json!({
        "schema_version": 1,
        "export_id": export_id,
        "exported_at": "2026-12-06T18:00:00Z",
        "source": { "application": "CashFlow Mobile", "device_id": "device-test" },
        "worker": { "id": "worker-test", "name": "Worker Test" },
        "route": null,
        "shift": {
            "id": "shift-test",
            "opened_at": "2026-12-06T08:00:00Z",
            "closed_at": "2026-12-06T18:00:00Z",
            "timezone": "America/Bogota",
            "start_location": null,
            "end_location": null,
            "breaks": []
        },
        "cash": null,
        "customers_registered": [],
        "visits": [],
        "sales": sales
    })
}

async fn use_zero_tax(pool: &PgPool) {
    sqlx::query("UPDATE app_settings SET tax_rate_bps = 0, currency_decimals = 2 WHERE id = 1")
        .execute(pool)
        .await
        .unwrap();
}

#[sqlx::test(migrations = "./migrations")]
async fn imports_completed_sale_and_decrements_inventory(pool: PgPool) {
    use_zero_tax(&pool).await;
    seed_variant(&pool, "import-123", 10_000, 5).await;

    let report = workday_sales_import::import_workday_sales(
        &pool,
        workday("export-1", vec![sale("sale-1", "import-123", 10_000)]),
    )
    .await
    .unwrap();

    assert_eq!(report.imported.len(), 1);
    assert!(report.rejected.is_empty());
    let stock: i32 =
        sqlx::query_scalar("SELECT stock FROM product_variants WHERE barcode = 'import-123'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(stock, 4);
    let sale_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sales")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(sale_count, 1);
}

#[sqlx::test(migrations = "./migrations")]
async fn rejects_bad_total_and_unknown_product_without_partial_sale_rows(pool: PgPool) {
    use_zero_tax(&pool).await;
    seed_variant(&pool, "import-valid", 10_000, 5).await;
    let report = workday_sales_import::import_workday_sales(
        &pool,
        workday(
            "export-invalid",
            vec![
                sale("sale-bad-total", "import-valid", 9_999),
                sale("sale-missing-product", "not-in-catalog", 10_000),
            ],
        ),
    )
    .await
    .unwrap();

    assert!(report.imported.is_empty());
    assert_eq!(report.rejected.len(), 2);
    assert!(report.rejected[0].reason.contains("total"));
    assert!(report.rejected[1].reason.contains("Producto inexistente"));
    let sale_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sales")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(sale_count, 0);
    let stock: i32 =
        sqlx::query_scalar("SELECT stock FROM product_variants WHERE barcode = 'import-valid'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(stock, 5);
}

#[sqlx::test(migrations = "./migrations")]
async fn repeated_export_is_idempotent_and_different_export_rejects_repeated_sale(pool: PgPool) {
    use_zero_tax(&pool).await;
    seed_variant(&pool, "import-repeat", 10_000, 5).await;
    let first_payload = workday(
        "export-repeat",
        vec![sale("sale-repeat", "import-repeat", 10_000)],
    );
    let first = workday_sales_import::import_workday_sales(&pool, first_payload.clone())
        .await
        .unwrap();
    let replay = workday_sales_import::import_workday_sales(&pool, first_payload)
        .await
        .unwrap();
    assert!(replay.replayed);
    assert_eq!(replay.imported, first.imported);
    let reused_export_id = workday_sales_import::import_workday_sales(
        &pool,
        workday(
            "export-repeat",
            vec![sale("sale-repeat", "import-repeat", 9_999)],
        ),
    )
    .await;
    assert!(reused_export_id
        .unwrap_err()
        .contains("contenido diferente"));

    let second_export = workday_sales_import::import_workday_sales(
        &pool,
        workday(
            "export-repeat-2",
            vec![sale("sale-repeat", "import-repeat", 10_000)],
        ),
    )
    .await
    .unwrap();
    assert!(second_export.imported.is_empty());
    assert_eq!(second_export.rejected.len(), 1);

    let sale_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sales")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(sale_count, 1);
    let stock: i32 =
        sqlx::query_scalar("SELECT stock FROM product_variants WHERE barcode = 'import-repeat'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(stock, 4);
}

/// Venta como la exporta el celular: IVA 0 (no conoce la tasa), subtotal
/// bruto y descuento total (por línea + general).
#[sqlx::test(migrations = "./migrations")]
async fn phone_sale_with_line_discount_imports_with_default_vat(pool: PgPool) {
    // Sin use_zero_tax: IVA por defecto (19 %).
    seed_variant(&pool, "import-vat", 5_000, 5).await;
    let phone_sale = json!({
        "id": "sale-vat",
        "invoice": "M-sale-vat",
        "visit_id": null,
        "customer_key": null,
        "created_at": "2026-12-06T10:00:00Z",
        "observations": null,
        "status": "completed",
        "subtotal": 10000,
        "discount": 1500,
        "tax": 0,
        "total": 8500,
        "items": [{
            "barcode": "import-vat",
            "name": "Producto de prueba",
            "quantity": 2,
            "unit_price": 5000,
            "discount": 1000,
            "tax": 0,
            "subtotal": 9000
        }],
        "payments": [{ "method": "cash", "amount": 8500 }]
    });

    let report =
        workday_sales_import::import_workday_sales(&pool, workday("export-vat", vec![phone_sale]))
            .await
            .unwrap();

    assert!(report.rejected.is_empty(), "{:?}", report.rejected);
    let (tax, items_tax): (i64, i64) = sqlx::query_as(
        "SELECT s.tax, (SELECT SUM(tax)::BIGINT FROM sale_items WHERE sale_id = s.id)
         FROM sales s",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(tax > 0, "el servidor calcula el IVA incluido");
    assert_eq!(items_tax, tax);
}

/// Las ventas del celular siempre van ligadas a una tienda de ruta, que no es
/// un cliente con documento en el servidor: entran sin cliente.
#[sqlx::test(migrations = "./migrations")]
async fn sales_at_route_stores_import_without_customer(pool: PgPool) {
    use_zero_tax(&pool).await;
    seed_variant(&pool, "import-store", 10_000, 5).await;
    let mut assigned = sale("sale-assigned", "import-store", 10_000);
    assigned["customer_key"] = json!("TDA:jumbo-la-mesa");
    let mut created = sale("sale-new-store", "import-store", 10_000);
    created["customer_key"] = json!("local:store-1");
    let mut payload = workday("export-stores", vec![assigned, created]);
    payload["customers_registered"] = json!([{
        "key": "local:store-1",
        "registered_at": "2026-12-06T09:00:00Z",
        "name": "La Esquina",
        "document_type": null,
        "document_number": null,
        "phone": null,
        "email": null,
        "address": "Calle 4",
        "city": "La Mesa",
        "location": { "latitude": 4.63, "longitude": -74.45 },
        "created_by_worker_id": "worker-test"
    }]);

    let report = workday_sales_import::import_workday_sales(&pool, payload)
        .await
        .unwrap();

    assert!(report.rejected.is_empty(), "{:?}", report.rejected);
    assert_eq!(report.imported.len(), 2);
    let linked: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM sales WHERE customer_id IS NOT NULL")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(linked, 0);
}

#[sqlx::test(migrations = "./migrations")]
async fn unknown_document_customer_is_still_rejected(pool: PgPool) {
    use_zero_tax(&pool).await;
    seed_variant(&pool, "import-doc", 10_000, 5).await;
    let mut with_document = sale("sale-doc", "import-doc", 10_000);
    with_document["customer_key"] = json!("CC:123456");

    let report = workday_sales_import::import_workday_sales(
        &pool,
        workday("export-doc", vec![with_document]),
    )
    .await
    .unwrap();

    assert!(report.imported.is_empty());
    assert_eq!(report.rejected.len(), 1);
}

/// Una venta rechazada (faltaba stock) entra al reimportar el mismo archivo
/// después de corregir la causa, sin duplicar las que ya habían entrado.
#[sqlx::test(migrations = "./migrations")]
async fn reimporting_the_same_file_retries_only_rejected_sales(pool: PgPool) {
    use_zero_tax(&pool).await;
    seed_variant(&pool, "import-ok", 10_000, 5).await;
    seed_variant(&pool, "import-short", 10_000, 0).await;
    let payload = workday(
        "export-retry",
        vec![
            sale("sale-ok", "import-ok", 10_000),
            sale("sale-short", "import-short", 10_000),
        ],
    );

    let first = workday_sales_import::import_workday_sales(&pool, payload.clone())
        .await
        .unwrap();
    assert_eq!(first.imported.len(), 1);
    assert_eq!(first.rejected.len(), 1);

    sqlx::query("UPDATE product_variants SET stock = 3 WHERE barcode = 'import-short'")
        .execute(&pool)
        .await
        .unwrap();
    let second = workday_sales_import::import_workday_sales(&pool, payload.clone())
        .await
        .unwrap();
    assert!(!second.replayed);
    assert!(second.rejected.is_empty(), "{:?}", second.rejected);
    assert_eq!(second.imported.len(), 2);

    let third = workday_sales_import::import_workday_sales(&pool, payload)
        .await
        .unwrap();
    assert!(third.replayed);
    let sales: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sales")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(sales, 2);
    let stock_ok: i32 =
        sqlx::query_scalar("SELECT stock FROM product_variants WHERE barcode = 'import-ok'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(
        stock_ok, 4,
        "la venta que ya había entrado no se descuenta dos veces"
    );
}

/// Una venta anulada en el celular no se importa ni cuenta como rechazo: la
/// jornada queda recibida y reimportarla repite el resultado.
#[sqlx::test(migrations = "./migrations")]
async fn sale_voided_on_the_phone_is_skipped_not_rejected(pool: PgPool) {
    use_zero_tax(&pool).await;
    seed_variant(&pool, "import-void", 10_000, 5).await;
    let mut voided = sale("sale-voided", "import-void", 10_000);
    voided["status"] = json!("cancelled");
    let payload = workday(
        "export-voided",
        vec![sale("sale-kept", "import-void", 10_000), voided],
    );

    let first = workday_sales_import::import_workday_sales(&pool, payload.clone())
        .await
        .unwrap();
    assert_eq!(first.imported.len(), 1);
    assert!(first.rejected.is_empty(), "{:?}", first.rejected);
    assert_eq!(first.skipped.len(), 1);
    assert_eq!(first.skipped[0].source_sale_id, "sale-voided");

    let again = workday_sales_import::import_workday_sales(&pool, payload)
        .await
        .unwrap();
    assert!(again.replayed);
    let stock: i32 =
        sqlx::query_scalar("SELECT stock FROM product_variants WHERE barcode = 'import-void'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(stock, 4, "solo la venta válida descuenta stock");
}

/// Un dato inválido en el archivo no se arregla reimportando: el rechazo es
/// definitivo y el reimporte repite el resultado en vez de reprocesar.
#[sqlx::test(migrations = "./migrations")]
async fn invalid_sale_data_is_a_permanent_rejection(pool: PgPool) {
    use_zero_tax(&pool).await;
    seed_variant(&pool, "import-bad", 10_000, 5).await;
    let payload = workday(
        "export-bad-total",
        vec![
            sale("sale-good", "import-bad", 10_000),
            sale("sale-bad-total", "import-bad", 99_999),
        ],
    );

    let first = workday_sales_import::import_workday_sales(&pool, payload.clone())
        .await
        .unwrap();
    assert_eq!(first.rejected.len(), 1);
    assert!(!first.rejected[0].retryable, "{:?}", first.rejected);

    let again = workday_sales_import::import_workday_sales(&pool, payload)
        .await
        .unwrap();
    assert!(again.replayed);
}

/// Falta de stock sí es reintentable.
#[sqlx::test(migrations = "./migrations")]
async fn missing_stock_is_a_retryable_rejection(pool: PgPool) {
    use_zero_tax(&pool).await;
    seed_variant(&pool, "import-none", 10_000, 0).await;
    let report = workday_sales_import::import_workday_sales(
        &pool,
        workday(
            "export-no-stock",
            vec![sale("sale-none", "import-none", 10_000)],
        ),
    )
    .await
    .unwrap();
    assert_eq!(report.rejected.len(), 1);
    assert!(report.rejected[0].retryable, "{:?}", report.rejected);
}
