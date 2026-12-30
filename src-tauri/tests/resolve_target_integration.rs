//! INV-06: cómo el importador de jornadas resuelve el código de una línea de venta.
//! Prioridad: barcode, luego sku y, solo si ninguno coincide, el id de la variante.
//! Dos variantes con el mismo barcode (o sku) siguen siendo ambiguas.

use pos_lib::modules::sales::workday_import::{import_workday_sales, WorkdaySalesImportReport};
use serde_json::{json, Value};
use sqlx::PgPool;
use std::sync::atomic::{AtomicI32, Ordering};

const PRICE: i64 = 1_000;

async fn product(pool: &PgPool) -> i32 {
    let category_id: i32 =
        sqlx::query_scalar("INSERT INTO categories (name) VALUES ('varios') RETURNING id")
            .fetch_one(pool)
            .await
            .unwrap();
    sqlx::query_scalar("INSERT INTO products (category_id, name) VALUES ($1, 'Producto') RETURNING id")
        .bind(category_id)
        .fetch_one(pool)
        .await
        .unwrap()
}

/// Cada variante lleva atributos distintos: la base exige `(product_id, attributes)` único.
static VARIANT_SEQ: AtomicI32 = AtomicI32::new(1);

async fn variant(pool: &PgPool, product_id: i32, barcode: Option<&str>, sku: Option<&str>) -> i32 {
    sqlx::query_scalar(
        "INSERT INTO product_variants (product_id, attributes, barcode, sku, price, stock)
         VALUES ($1, jsonb_build_object('n', $5::int), $2, $3, $4, 100) RETURNING id",
    )
    .bind(product_id)
    .bind(barcode)
    .bind(sku)
    .bind(PRICE)
    .bind(VARIANT_SEQ.fetch_add(1, Ordering::Relaxed))
    .fetch_one(pool)
    .await
    .unwrap()
}

/// El esquema declara `barcode` y `sku` UNIQUE, así que la defensa «ambigua» del importador solo
/// es alcanzable con datos que esa restricción no habría dejado entrar (bases viejas o
/// restauradas). Para fijar esa defensa el test quita la restricción en su base temporal.
async fn drop_unique(pool: &PgPool, constraint: &str) {
    sqlx::query(&format!("ALTER TABLE product_variants DROP CONSTRAINT {constraint}"))
        .execute(pool)
        .await
        .unwrap();
}

/// La migración 102 tampoco deja repetir un código entre variantes: para simular datos viejos se apaga.
async fn allow_legacy_duplicates(pool: &PgPool) {
    sqlx::query("ALTER TABLE product_variants DISABLE TRIGGER trg_variant_code_unique_across")
        .execute(pool)
        .await
        .unwrap();
}

/// Una jornada con una sola venta de 1 unidad del código dado. `tag` hace únicos
/// el export, el turno y la venta para poder importar varias en el mismo test.
fn workday(tag: &str, code: &str) -> Value {
    json!({
        "schema_version": 1,
        "export_id": format!("exp-rt-{tag}"),
        "exported_at": "2026-12-22T18:00:00-05:00",
        "source": { "application": "CashFlow-POS", "device_id": "movil-w1" },
        "worker": { "id": "w1", "name": "Andrés Rojas" },
        "route": null,
        "shift": {
            "id": format!("shift-rt-{tag}"), "opened_at": "2026-12-22T09:00:00-05:00",
            "closed_at": "2026-12-22T17:00:00-05:00", "timezone": "America/Bogota",
            "start_location": null, "end_location": null, "breaks": []
        },
        "cash": null, "customers_registered": [], "visits": [],
        "sales": [{
            "id": format!("sale-rt-{tag}"), "invoice": format!("RT-{tag}"),
            "created_at": "2026-12-22T10:00:00-05:00",
            "customer_key": null, "observations": null, "status": "completed",
            "subtotal": PRICE, "discount": 0, "tax": 0, "total": PRICE,
            "items": [{
                "barcode": code, "quantity": 1, "unit_price": PRICE,
                "discount": 0, "tax": 0, "subtotal": PRICE
            }],
            "payments": [{ "method": "cash", "amount": PRICE }]
        }]
    })
}

async fn sell(pool: &PgPool, tag: &str, code: &str) -> WorkdaySalesImportReport {
    import_workday_sales(pool, workday(tag, code)).await.unwrap()
}

/// Variante a la que quedó asociada la única línea vendida.
async fn sold_variant(pool: &PgPool, report: &WorkdaySalesImportReport) -> i32 {
    assert_eq!(report.imported.len(), 1, "{:?}", report.rejected);
    sqlx::query_scalar("SELECT variant_id FROM sale_items WHERE sale_id = $1")
        .bind(report.imported[0].sale_id)
        .fetch_one(pool)
        .await
        .unwrap()
}

#[sqlx::test(migrations = "./migrations")]
async fn barcode_wins_over_the_id_of_another_variant(pool: PgPool) {
    let p = product(&pool).await;
    let other = variant(&pool, p, Some("7700000000001"), None).await;
    // El código de esta variante es, casualmente, el id de la anterior.
    let by_barcode = variant(&pool, p, Some(&other.to_string()), None).await;
    let report = sell(&pool, "a", &other.to_string()).await;
    assert_eq!(sold_variant(&pool, &report).await, by_barcode);
}

#[sqlx::test(migrations = "./migrations")]
async fn sku_wins_over_the_id_of_another_variant(pool: PgPool) {
    let p = product(&pool).await;
    let other = variant(&pool, p, Some("7700000000002"), None).await;
    let by_sku = variant(&pool, p, None, Some(&other.to_string())).await;
    let report = sell(&pool, "b", &other.to_string()).await;
    assert_eq!(sold_variant(&pool, &report).await, by_sku);
}

#[sqlx::test(migrations = "./migrations")]
async fn barcode_wins_over_a_sku_of_another_variant(pool: PgPool) {
    allow_legacy_duplicates(&pool).await;
    let p = product(&pool).await;
    let _by_sku = variant(&pool, p, None, Some("COD-77")).await;
    let by_barcode = variant(&pool, p, Some("COD-77"), None).await;
    let report = sell(&pool, "c", "COD-77").await;
    assert_eq!(sold_variant(&pool, &report).await, by_barcode);
}

#[sqlx::test(migrations = "./migrations")]
async fn the_id_is_used_only_when_no_barcode_or_sku_matches(pool: PgPool) {
    let p = product(&pool).await;
    let target = variant(&pool, p, Some("7700000000003"), Some("SKU-3")).await;
    let report = sell(&pool, "d", &target.to_string()).await;
    assert_eq!(sold_variant(&pool, &report).await, target);
}

#[sqlx::test(migrations = "./migrations")]
async fn two_variants_with_the_same_barcode_stay_ambiguous(pool: PgPool) {
    drop_unique(&pool, "product_variants_barcode_key").await;
    allow_legacy_duplicates(&pool).await;
    let p = product(&pool).await;
    variant(&pool, p, Some("7700000000004"), None).await;
    variant(&pool, p, Some("7700000000004"), None).await;
    let report = sell(&pool, "e", "7700000000004").await;
    assert!(report.imported.is_empty());
    assert_eq!(report.rejected.len(), 1);
    assert!(
        report.rejected[0].reason.contains("identifica más de una variante"),
        "{}",
        report.rejected[0].reason
    );
}

#[sqlx::test(migrations = "./migrations")]
async fn two_variants_with_the_same_sku_stay_ambiguous(pool: PgPool) {
    drop_unique(&pool, "product_variants_sku_key").await;
    allow_legacy_duplicates(&pool).await;
    let p = product(&pool).await;
    variant(&pool, p, None, Some("SKU-DUP")).await;
    variant(&pool, p, None, Some("SKU-DUP")).await;
    let report = sell(&pool, "f", "SKU-DUP").await;
    assert!(report.imported.is_empty());
    assert_eq!(report.rejected.len(), 1);
    assert!(
        report.rejected[0].reason.contains("identifica más de una variante"),
        "{}",
        report.rejected[0].reason
    );
}

#[sqlx::test(migrations = "./migrations")]
async fn an_unknown_code_is_still_a_missing_product(pool: PgPool) {
    let p = product(&pool).await;
    variant(&pool, p, Some("7700000000005"), None).await;
    let report = sell(&pool, "g", "no-existe-999999").await;
    assert!(report.imported.is_empty());
    assert!(report.rejected[0].reason.contains("Producto inexistente"), "{}", report.rejected[0].reason);
}
