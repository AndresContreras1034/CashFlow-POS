//! R4: capital inmovilizado por antigüedad.

use chrono::{Duration, NaiveDate};
use pos_lib::modules::reports::dormant::dormant_capital;
use sqlx::PgPool;

async fn today(pool: &PgPool) -> NaiveDate {
    sqlx::query_scalar("SELECT debt_today()").fetch_one(pool).await.unwrap()
}

async fn category(pool: &PgPool, name: &str) -> i32 {
    sqlx::query_scalar("INSERT INTO categories (name) VALUES ($1) RETURNING id").bind(name).fetch_one(pool).await.unwrap()
}

/// Variante con stock y costo; `created_days_ago` fija su fecha de creación.
async fn variant(pool: &PgPool, category: i32, name: &str, stock: i32, cost: i64, created_days_ago: i32) -> i32 {
    let product: i32 = sqlx::query_scalar("INSERT INTO products (category_id, name) VALUES ($1, $2) RETURNING id").bind(category).bind(name).fetch_one(pool).await.unwrap();
    sqlx::query_scalar(
        "INSERT INTO product_variants (product_id, attributes, price, cost, stock, stock_min, created_at)
         VALUES ($1, '{}'::jsonb, 9000, $2, $3, 0, NOW() - make_interval(days => $4)) RETURNING id",
    )
    .bind(product)
    .bind(cost)
    .bind(stock)
    .bind(created_days_ago)
    .fetch_one(pool)
    .await
    .unwrap()
}

async fn sell(pool: &PgPool, variant: i32, days_ago: i32, courtesy: bool) {
    let sale: i32 = sqlx::query_scalar(
        "INSERT INTO sales (subtotal, tax, discount, total, status, created_by, created_at, gross_semantics, courtesy_reason)
         VALUES (1000, 0, 0, $1, 'completed', 't', NOW() - make_interval(days => $2), TRUE, $3) RETURNING id",
    )
    .bind(if courtesy { 0i64 } else { 1000 })
    .bind(days_ago)
    .bind(courtesy.then_some("regalo"))
    .fetch_one(pool)
    .await
    .unwrap();
    sqlx::query("INSERT INTO sale_items (sale_id, variant_id, quantity, unit_price, unit_cost, discount, tax, subtotal) VALUES ($1, $2, 1, 1000, 500, 0, 0, 1000)")
        .bind(sale)
        .bind(variant)
        .execute(pool)
        .await
        .unwrap();
}

async fn entry(pool: &PgPool, variant: i32, days_ago: i32) {
    sqlx::query(
        "INSERT INTO inventory_movements (variant_id, movement_type, quantity, stock_before, stock_after, unit_cost, created_at)
         VALUES ($1, 'purchase', 5, 0, 5, 100, NOW() - make_interval(days => $2))",
    )
    .bind(variant)
    .bind(days_ago)
    .execute(pool)
    .await
    .unwrap();
}

#[sqlx::test(migrations = "./migrations")]
async fn idle_days_use_the_latest_of_sale_purchase_and_creation(pool: PgPool) {
    let t = today(&pool).await;
    let cat = category(&pool, "Dulces").await;
    let other = category(&pool, "Aseo").await;
    // 1) vendido hace 100 días, creado hace 400, stock 10 × 2.000 = 20.000 → 61-90? no: 100 días → 91-180.
    let a = variant(&pool, cat, "Chocolate", 10, 2_000, 400).await;
    sell(&pool, a, 100, false).await;
    // 2) vendido hace 200 y recién comprado hace 10 → NO está parado.
    let b = variant(&pool, cat, "Gomitas", 5, 1_000, 400).await;
    sell(&pool, b, 200, false).await;
    entry(&pool, b, 10).await;
    // 3) nunca vendido, creado hace 45 días → 31-60. 4 × 500 = 2.000.
    let c = variant(&pool, other, "Jabón", 4, 500, 45).await;
    // 4) solo una cortesía hace 5 días: no cuenta como venta; creado hace 300 → 181+.
    let d = variant(&pool, cat, "Regalo", 2, 7_000, 300).await;
    sell(&pool, d, 5, true).await;
    // 5) sin costo: se avisa y no suma valor. Creado hace 70 días → 61-90.
    let e = variant(&pool, other, "Sin costo", 9, 0, 70).await;
    // 6) sin stock: no entra.
    variant(&pool, cat, "Agotado", 0, 900, 500).await;

    let report = dormant_capital(&pool, None, 0, 61).await.unwrap();
    assert_eq!(report.today, t);
    let by_id = |id: i32| report.products.iter().find(|p| p.variant_id == id);
    assert_eq!(by_id(a).unwrap().days_idle, 100);
    assert_eq!(by_id(a).unwrap().value, 20_000);
    assert!(by_id(b).is_none(), "lo recién comprado no está parado");
    assert_eq!(by_id(c).unwrap().days_idle, 45);
    assert_eq!(by_id(d).unwrap().days_idle, 300);
    assert_eq!(by_id(d).unwrap().last_sale, None, "la cortesía no cuenta como venta");
    assert!(by_id(e).unwrap().cost_missing);
    assert_eq!(by_id(e).unwrap().value, 0);

    // Totales: inventario con stock = 20.000 + 5.000 + 2.000 + 14.000 + 0 = 41.000; inmovilizado (≥ 61 días) = 20.000 + 14.000.
    assert_eq!(report.inventory_value, 41_000);
    assert_eq!(report.dormant_value, 34_000);
    assert_eq!(report.dormant_share_bps, Some(8_293));
    assert_eq!(report.buckets.iter().map(|b| (b.value, b.count)).collect::<Vec<_>>(), vec![(2_000, 1), (0, 1), (20_000, 1), (14_000, 1)]);
    // Orden: mayor valor primero.
    assert_eq!(report.products.iter().map(|p| p.variant_id).collect::<Vec<_>>(), vec![a, d, c, e]);

    // Filtros: categoría y valor mínimo.
    let only_other = dormant_capital(&pool, Some(other), 0, 61).await.unwrap();
    assert_eq!(only_other.products.iter().map(|p| p.variant_id).collect::<Vec<_>>(), vec![c, e]);
    assert_eq!(dormant_capital(&pool, None, 10_000, 61).await.unwrap().products.len(), 2);
    // Un corte más largo cambia solo el «inmovilizado».
    assert_eq!(dormant_capital(&pool, None, 0, 150).await.unwrap().dormant_value, 14_000);

    // La última venta del resumen coincide con el cálculo directo sobre las ventas.
    let direct: Option<NaiveDate> = sqlx::query_scalar(
        "SELECT MAX((s.created_at AT TIME ZONE (SELECT timezone FROM app_settings WHERE id = 1))::DATE)
           FROM sale_items si JOIN sales s ON s.id = si.sale_id
          WHERE si.variant_id = $1 AND s.status = 'completed' AND s.courtesy_reason IS NULL",
    )
    .bind(a)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(by_id(a).unwrap().last_sale, direct);
    assert_eq!(direct, Some(t - Duration::days(100)));
}
