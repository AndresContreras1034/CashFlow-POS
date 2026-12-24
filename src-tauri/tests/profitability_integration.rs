//! R5: rentabilidad por producto, A/B/C y deriva del costo; debe coincidir con «Más vendidos».

use chrono::NaiveDate;
use pos_lib::modules::reports::dto::{DateRange, RankBy};
use pos_lib::modules::reports::profitability::{profitability, AbcClass};
use pos_lib::modules::reports::repository::fetch_top_products_direct;
use sqlx::PgPool;

const TZ: &str = "America/Bogota";

fn d(s: &str) -> NaiveDate {
    s.parse().unwrap()
}

async fn variant(pool: &PgPool, name: &str, cost_now: i64) -> i32 {
    let category: i32 = match sqlx::query_scalar("SELECT id FROM categories LIMIT 1").fetch_optional(pool).await.unwrap() {
        Some(id) => id,
        None => sqlx::query_scalar("INSERT INTO categories (name) VALUES ('c') RETURNING id").fetch_one(pool).await.unwrap(),
    };
    let product: i32 = sqlx::query_scalar("INSERT INTO products (category_id, name) VALUES ($1, $2) RETURNING id").bind(category).bind(name).fetch_one(pool).await.unwrap();
    sqlx::query_scalar("INSERT INTO product_variants (product_id, attributes, price, cost, stock, stock_min) VALUES ($1, '{}'::jsonb, 9000, $2, 100, 0) RETURNING id").bind(product).bind(cost_now).fetch_one(pool).await.unwrap()
}

/// Vende `units` a `price` c/u con costo `cost` (None = sin costo) el día dado.
async fn sell(pool: &PgPool, variant: i32, units: i32, price: i64, cost: Option<i64>, day: &str) {
    let total = price * i64::from(units);
    let sale: i32 = sqlx::query_scalar(
        "INSERT INTO sales (subtotal, tax, discount, total, status, created_by, created_at, gross_semantics)
         VALUES ($1, 0, 0, $1, 'completed', 't', ($2::DATE + TIME '12:00') AT TIME ZONE (SELECT timezone FROM app_settings WHERE id = 1), TRUE) RETURNING id",
    )
    .bind(total)
    .bind(day)
    .fetch_one(pool)
    .await
    .unwrap();
    sqlx::query("INSERT INTO sale_items (sale_id, variant_id, quantity, unit_price, unit_cost, discount, tax, subtotal) VALUES ($1, $2, $3, $4, $5, 0, 0, $6)")
        .bind(sale)
        .bind(variant)
        .bind(units)
        .bind(price)
        .bind(cost)
        .bind(total)
        .execute(pool)
        .await
        .unwrap();
}

#[sqlx::test(migrations = "./migrations")]
async fn abc_margin_drift_and_equality_with_top_products(pool: PgPool) {
    // Utilidad: A 8.000 (costo 200 de 1.000 ×10), B 1.500, C 300, D 100, E sin costo, F negativa.
    let a = variant(&pool, "Estrella", 200).await;
    sell(&pool, a, 10, 1_000, Some(200), "2025-03-03").await;
    let b = variant(&pool, "Buen producto", 700).await; // costo subió: vendió a 500, hoy cuesta 700
    sell(&pool, b, 5, 800, Some(500), "2025-03-04").await;
    let c = variant(&pool, "Regular", 100).await;
    sell(&pool, c, 3, 200, Some(100), "2025-03-05").await;
    let dd = variant(&pool, "Poco", 90).await;
    sell(&pool, dd, 2, 150, Some(100), "2025-03-06").await;
    let e = variant(&pool, "Sin costo", 0).await;
    sell(&pool, e, 4, 500, None, "2025-03-07").await;
    let f = variant(&pool, "Pierde", 900).await;
    sell(&pool, f, 6, 800, Some(900), "2025-03-08").await;
    sell(&pool, a, 5, 1_000, Some(200), "2025-03-20").await; // más ventas de A en otro día

    let report = profitability(&pool, d("2025-03-01"), d("2025-03-31"), None).await.unwrap();
    let row = |id: i32| report.rows.iter().find(|r| r.variant_id == id).unwrap();
    // A: 15 × (1000 − 200) = 12.000, margen 80 %.
    assert_eq!((row(a).profit, row(a).margin_bps, row(a).profit_per_unit), (12_000, Some(8_000), Some(800)));
    assert_eq!(row(b).profit, 5 * 300);
    assert_eq!(row(f).profit, -600);
    assert_eq!((row(e).profit, row(e).uncosted_units_milli, row(e).margin_bps), (0, 4_000, None));
    // Positivos: 12.000 + 1.500 + 300 + 100 = 13.900. A empieza en 0 (A); B en 12.000 (86,3 % → B); C en 13.500 (97,1 % → C); D en 13.800 → C.
    assert_eq!([row(a).class, row(b).class, row(c).class, row(dd).class], [AbcClass::A, AbcClass::B, AbcClass::C, AbcClass::C]);
    assert_eq!([row(e).class, row(f).class], [AbcClass::None, AbcClass::None]);
    assert_eq!((report.class_a, report.class_b, report.class_c), (1, 1, 2));
    assert_eq!(row(a).share_bps + row(b).share_bps + row(c).share_bps + row(dd).share_bps, 10_000);
    // Deriva: B se vendió a costo 500 y hoy cuesta 700 → +200 (+40 %); es lo primero a revisar.
    assert_eq!((row(b).avg_sold_cost, row(b).cost_drift, row(b).cost_drift_bps), (Some(500), Some(200), Some(4_000)));
    assert_eq!(row(a).cost_drift, Some(0));
    assert_eq!(report.review_price, vec![b]); // F se vendió a 900 y cuesta 900: sin deriva
    assert_eq!(report.rows[0].variant_id, a, "ordenado por utilidad");

    // Igualdad con «Más vendidos» (ingreso, utilidad, unidades).
    let range = DateRange { from: d("2025-03-01"), to: d("2025-03-31") };
    let top = fetch_top_products_direct(&pool, &range, TZ, None, 100, RankBy::Profit).await.unwrap();
    for t in &top {
        let r = row(t.variant_id);
        assert_eq!((r.revenue, r.profit, r.units_milli), (t.revenue, t.profit, t.units_milli), "{}", t.product_name);
    }
    assert_eq!(top.len(), report.rows.len());
    assert_eq!(report.total_profit, 12_000 + 1_500 + 300 + 100 - 600);

    // Filtro por categoría vacía y rango inválido.
    assert!(profitability(&pool, d("2025-03-01"), d("2025-03-31"), Some(-1)).await.unwrap().rows.is_empty());
    assert!(profitability(&pool, d("2025-03-31"), d("2025-03-01"), None).await.is_err());
}
