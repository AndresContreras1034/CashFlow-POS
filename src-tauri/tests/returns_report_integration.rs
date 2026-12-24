//! R9: devoluciones por producto, motivo y vendedor; deben cuadrar con la nómina y con las ventas.

use chrono::NaiveDate;
use pos_lib::modules::payroll::service::devoluciones_del_periodo;
use pos_lib::modules::reports::returns_report::returns_report;
use sqlx::PgPool;

fn d(s: &str) -> NaiveDate {
    s.parse().unwrap()
}

async fn variant(pool: &PgPool, name: &str) -> i32 {
    let category: i32 = match sqlx::query_scalar("SELECT id FROM categories LIMIT 1").fetch_optional(pool).await.unwrap() {
        Some(id) => id,
        None => sqlx::query_scalar("INSERT INTO categories (name) VALUES ('c') RETURNING id").fetch_one(pool).await.unwrap(),
    };
    let product: i32 = sqlx::query_scalar("INSERT INTO products (category_id, name) VALUES ($1, $2) RETURNING id").bind(category).bind(name).fetch_one(pool).await.unwrap();
    sqlx::query_scalar("INSERT INTO product_variants (product_id, attributes, price, cost, stock, stock_min) VALUES ($1, '{}'::jsonb, 9000, 100, 50, 0) RETURNING id").bind(product).fetch_one(pool).await.unwrap()
}

/// Venta completada de `units` del producto, atribuida a `worker` si viene. Devuelve (venta, renglón).
async fn sale(pool: &PgPool, variant: i32, units: i32, day: &str, unit_cost: Option<i64>, worker: Option<&str>) -> (i32, i32) {
    let total = 1000 * i64::from(units);
    let sale: i32 = sqlx::query_scalar(
        "INSERT INTO sales (subtotal, tax, discount, total, status, created_by, created_at, gross_semantics)
         VALUES ($1, 0, 0, $1, 'completed', 't', ($2::DATE + TIME '12:00') AT TIME ZONE (SELECT timezone FROM app_settings WHERE id = 1), TRUE) RETURNING id",
    )
    .bind(total)
    .bind(day)
    .fetch_one(pool)
    .await
    .unwrap();
    let item: i32 = sqlx::query_scalar("INSERT INTO sale_items (sale_id, variant_id, quantity, unit_price, unit_cost, discount, tax, subtotal) VALUES ($1, $2, $3, 1000, $4, 0, 0, $5) RETURNING id")
        .bind(sale)
        .bind(variant)
        .bind(units)
        .bind(unit_cost)
        .bind(total)
        .fetch_one(pool)
        .await
        .unwrap();
    if let Some(worker) = worker {
        sqlx::query("INSERT INTO workday_sales_imports (device_id, export_id, shift_id, worker_id, source_application, payload_sha256) VALUES ('d', $1, $1, $2, 'movil', $1) ON CONFLICT DO NOTHING")
            .bind(format!("e-{worker}"))
            .bind(worker)
            .execute(pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO imported_workday_sales (device_id, source_sale_id, source_export_id, sale_id, source_invoice) VALUES ('d', $1, $2, $3, $1)")
            .bind(format!("s{sale}"))
            .bind(format!("e-{worker}"))
            .bind(sale)
            .execute(pool)
            .await
            .unwrap();
    }
    (sale, item)
}

#[allow(clippy::too_many_arguments)]
async fn give_back(pool: &PgPool, sale: i32, item: i32, variant: i32, units: i32, reason: &str, destination: &str, day: &str) -> i64 {
    let value = 1000 * i64::from(units);
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO sale_returns (idempotency_key, sale_id, return_date, reason_code, total_value, total_tax, total_units, created_by, created_at)
         VALUES (gen_random_uuid(), $1, $2::DATE, $3, $4, 0, $5, 't', ($2::DATE + TIME '15:00') AT TIME ZONE (SELECT timezone FROM app_settings WHERE id = 1)) RETURNING id",
    )
    .bind(sale)
    .bind(day)
    .bind(reason)
    .bind(value)
    .bind(units)
    .fetch_one(pool)
    .await
    .unwrap();
    sqlx::query("INSERT INTO sale_return_items (return_id, sale_item_id, variant_id, quantity, destination, value, tax) VALUES ($1, $2, $3, $4, $5, $6, 0)")
        .bind(id)
        .bind(item)
        .bind(variant)
        .bind(units)
        .bind(destination)
        .bind(value)
        .execute(pool)
        .await
        .unwrap();
    id
}

#[sqlx::test(migrations = "./migrations")]
async fn returns_by_product_reason_and_seller(pool: PgPool) {
    sqlx::query("INSERT INTO field_workers (id, name) VALUES ('ana', 'Ana'), ('beto', 'Beto')").execute(&pool).await.unwrap();
    let choc = variant(&pool, "Chocolate").await;
    let gum = variant(&pool, "Gomitas").await;
    let (s1, i1) = sale(&pool, choc, 10, "2025-03-03", Some(400), Some("ana")).await;
    let (s2, i2) = sale(&pool, gum, 20, "2025-03-04", Some(300), Some("beto")).await;
    let (s3, i3) = sale(&pool, choc, 10, "2025-03-05", None, None).await;
    // Una venta de antes del rango devuelta dentro del rango: cuenta por la fecha de la devolución.
    let (s4, i4) = sale(&pool, gum, 5, "2025-01-10", Some(300), Some("ana")).await;

    give_back(&pool, s1, i1, choc, 2, "damaged", "waste", "2025-03-06").await; // merma al costo 400 → 800
    give_back(&pool, s2, i2, gum, 4, "store_closed", "restock", "2025-03-07").await;
    give_back(&pool, s3, i3, choc, 1, "damaged", "waste", "2025-03-08").await; // sin costo, sin vendedor
    give_back(&pool, s4, i4, gum, 1, "expired", "waste", "2025-03-09").await; // merma al costo 300
    let voided = give_back(&pool, s2, i2, gum, 9, "order_error", "restock", "2025-03-10").await;
    sqlx::query("UPDATE sale_returns SET status = 'voided', voided_at = NOW(), voided_by = 't', void_reason = 'x' WHERE id = $1").bind(voided).execute(&pool).await.unwrap();

    let report = returns_report(&pool, d("2025-03-01"), d("2025-03-31"), None).await.unwrap();
    assert_eq!((report.total_value, report.total_units), (8_000, 8));
    assert_eq!(report.waste_value, 4_000);
    assert_eq!((report.lost_cost, report.waste_units_without_cost), (2 * 400 + 300, 1));

    // Por producto: Chocolate devolvió 3 de 20 vendidos (15 %), Gomitas 5 de 20 vendidos en el período (25 %).
    let choc_row = report.by_product.iter().find(|p| p.variant_id == choc).unwrap();
    assert_eq!((choc_row.units, choc_row.value, choc_row.waste_units, choc_row.sold_milli, choc_row.rate_bps), (3, 3_000, 3, 20_000, Some(1_500)));
    let gum_row = report.by_product.iter().find(|p| p.variant_id == gum).unwrap();
    assert_eq!((gum_row.units, gum_row.sold_milli, gum_row.rate_bps), (5, 20_000, Some(2_500)));

    // Por motivo y por vendedor.
    let reasons: Vec<(&str, i64)> = report.by_reason.iter().map(|r| (r.reason_code.as_str(), r.value)).collect();
    assert_eq!(reasons, vec![("store_closed", 4_000), ("damaged", 3_000), ("expired", 1_000)]);
    let sellers: Vec<(&str, i64)> = report.by_seller.iter().map(|s| (s.worker_id.as_str(), s.value)).collect();
    assert_eq!(sellers, vec![("beto", 4_000), ("ana", 3_000), ("", 1_000)]);
    assert_eq!(report.by_seller.iter().find(|s| s.worker_id == "beto").unwrap().sales, 20_000);

    // Cuadra con la nómina (devoluciones del período por vendedor).
    let mut conn = pool.acquire().await.unwrap();
    for s in &report.by_seller {
        if !s.worker_id.is_empty() {
            assert_eq!(devoluciones_del_periodo(&mut conn, &s.worker_id, d("2025-03-01"), d("2025-03-31")).await.unwrap(), s.value);
        }
    }
    drop(conn);

    // Filtro por vendedor.
    let ana = returns_report(&pool, d("2025-03-01"), d("2025-03-31"), Some("ana")).await.unwrap();
    assert_eq!((ana.total_value, ana.lost_cost), (3_000, 800 + 300));
    assert!(returns_report(&pool, d("2025-03-31"), d("2025-03-01"), None).await.is_err());
}
