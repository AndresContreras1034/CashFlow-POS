//! PERF-04: el resumen diario debe dar EXACTAMENTE lo mismo que el cálculo directo, al centavo,
//! después de importar, editar, anular, devolver, cambiar costos o cambiar de zona horaria.

use chrono::NaiveDate;
use pos_lib::modules::reports::dto::{DateRange, RankBy};
use pos_lib::modules::reports::repository::{
    fetch_sales_by_category, fetch_sales_by_category_direct, fetch_sales_kpis, fetch_sales_kpis_direct,
    fetch_sales_series, fetch_sales_series_direct, fetch_top_products, fetch_top_products_direct,
};
use pos_lib::modules::reports::summary::{rebuild_all, refresh};
use sqlx::PgPool;

const TZ: &str = "America/Bogota";

fn d(y: i32, m: u32, day: u32) -> NaiveDate {
    NaiveDate::from_ymd_opt(y, m, day).unwrap()
}

/// 12 variantes en 3 categorías (4 productos de 3 variantes); devuelve la primera.
async fn variant(pool: &PgPool) -> i32 {
    let mut first = 0;
    for c in 0..3 {
        let category: i32 = sqlx::query_scalar("INSERT INTO categories (name) VALUES ($1) RETURNING id").bind(format!("cat-{c}")).fetch_one(pool).await.unwrap();
        for p in 0..4 {
            let product: i32 = sqlx::query_scalar("INSERT INTO products (category_id, name) VALUES ($1, $2) RETURNING id").bind(category).bind(format!("prod-{c}-{p}")).fetch_one(pool).await.unwrap();
            for v in 0..3 {
                let id: i32 = sqlx::query_scalar("INSERT INTO product_variants (product_id, attributes, price, cost, stock, stock_min) VALUES ($1, jsonb_build_object('v', $2::text), 10000, 4000, 1000000, 1) RETURNING id")
                    .bind(product)
                    .bind(v.to_string())
                    .fetch_one(pool)
                    .await
                    .unwrap();
                if first == 0 {
                    first = id;
                }
            }
        }
    }
    first
}

/// `n` ventas repartidas en ~`days` días desde 2025-01-01, con estados, cortesías, descuentos, impuestos,
/// renglones sin costo y horas pegadas a la medianoche local (UTC-5) para probar los límites del día.
async fn seed(pool: &PgPool, _variant: i32, n: i32, days: i32) {
    sqlx::query("SELECT setseed(0.42)").execute(pool).await.unwrap();
    sqlx::query(
        "INSERT INTO sales (subtotal, tax, discount, total, status, created_by, created_at, courtesy_reason,
                            gross_semantics, voided_at, void_reason, voided_by)
         SELECT 10000 + g % 7 * 1000, g % 5 * 100, g % 3 * 50,
                CASE WHEN g % 20 = 0 THEN 0 ELSE 10000 + g % 7 * 1000 + g % 5 * 100 - g % 3 * 50 END,
                s.st::sale_status, 'perf', s.ts,
                CASE WHEN g % 20 = 0 THEN 'cortesía' END, TRUE,
                CASE WHEN s.st <> 'completed' THEN s.ts END,
                CASE WHEN s.st <> 'completed' THEN 'x' END,
                CASE WHEN s.st <> 'completed' THEN 'perf' END
           FROM generate_series(1, $1) g
           CROSS JOIN LATERAL (SELECT
                CASE WHEN g % 13 = 0 THEN 'cancelled' WHEN g % 29 = 0 THEN 'refunded' ELSE 'completed' END AS st,
                (TIMESTAMPTZ '2025-01-01 00:00:00+00' + make_interval(days => g % $2)
                   + (CASE g % 4 WHEN 0 THEN INTERVAL '4 hours 59 minutes 59 seconds'  -- 23:59:59 del día anterior (Bogotá)
                                 WHEN 1 THEN INTERVAL '5 hours'                          -- 00:00:00 (Bogotá)
                                 WHEN 2 THEN INTERVAL '12 hours 30 minutes'
                                 ELSE INTERVAL '28 hours 59 minutes 59 seconds' END)) AS ts) s",
    )
    .bind(n)
    .bind(days)
    .execute(pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO sale_items (sale_id, variant_id, quantity, unit_price, unit_cost, discount, tax, subtotal)
         SELECT s.id, (SELECT array_agg(id ORDER BY id) FROM product_variants)[1 + ((s.id + k) % (SELECT COUNT(*) FROM product_variants))::int], 1 + (s.id % 3)::int, 5000, CASE WHEN s.id % 10 = 0 THEN NULL ELSE 2000 + (s.id % 4) * 100 END,
                0, 0, 5000
           FROM sales s CROSS JOIN generate_series(1, 1 + (s.id % 3)::int) k",
    )
    .execute(pool)
    .await
    .unwrap();
}

fn ranges() -> Vec<DateRange> {
    vec![
        DateRange { from: d(2024, 12, 1), to: d(2027, 6, 30) },
        DateRange { from: d(2025, 3, 1), to: d(2025, 5, 1) }, // 62 días exactos
        DateRange { from: d(2025, 2, 15), to: d(2026, 1, 3) },
        DateRange { from: d(2026, 1, 1), to: d(2026, 12, 31) },
        DateRange { from: d(2025, 6, 10), to: d(2025, 9, 30) },
    ]
}

async fn assert_same(pool: &PgPool, tz: &str, what: &str) {
    for range in ranges() {
        let direct = fetch_sales_kpis_direct(pool, &range, tz, 0).await.unwrap();
        let summary = fetch_sales_kpis(pool, &range, tz, 0).await.unwrap();
        assert_eq!(direct, summary, "KPIs {what} {}..{}", range.from, range.to);
        for rank in [RankBy::Units, RankBy::Revenue, RankBy::Profit] {
            for category in [None, Some(first_category(pool).await)] {
                let direct = fetch_top_products_direct(pool, &range, tz, category, 50, rank).await.unwrap();
                let summary = fetch_top_products(pool, &range, tz, category, 50, rank).await.unwrap();
                assert_eq!(direct, summary, "top productos {rank:?} {category:?} {what} {}..{}", range.from, range.to);
            }
        }
        let direct = fetch_sales_by_category_direct(pool, &range, tz).await.unwrap();
        let summary = fetch_sales_by_category(pool, &range, tz).await.unwrap();
        assert_eq!(direct, summary, "categorías {what} {}..{}", range.from, range.to);
        for granularity in ["day", "month"] {
            let direct = fetch_sales_series_direct(pool, &range, tz, granularity).await.unwrap();
            let summary = fetch_sales_series(pool, &range, tz, granularity).await.unwrap();
            assert_eq!(direct, summary, "serie {granularity} {what} {}..{}", range.from, range.to);
        }
    }
}

async fn first_category(pool: &PgPool) -> i32 {
    sqlx::query_scalar::<_, Option<i32>>("SELECT MIN(id) FROM categories").fetch_one(pool).await.unwrap().unwrap_or(0)
}

async fn dump(pool: &PgPool) -> Vec<String> {
    let mut rows: Vec<String> = sqlx::query_scalar("SELECT s::text FROM sales_daily_summary s ORDER BY day").fetch_all(pool).await.unwrap();
    rows.extend(sqlx::query_scalar::<_, String>("SELECT s::text FROM sales_daily_variant s ORDER BY day, variant_id").fetch_all(pool).await.unwrap());
    rows
}

#[sqlx::test(migrations = "./migrations")]
async fn summary_equals_direct_after_import_edit_void_return_and_cost_changes(pool: PgPool) {
    let v = variant(&pool).await;
    seed(&pool, v, 4_000, 700).await;
    assert_same(&pool, TZ, "tras la carga inicial").await;

    // Después de leer no quedan días sucios dentro del rango pedido.
    let range = DateRange { from: d(2024, 12, 1), to: d(2027, 6, 30) };
    let dirty: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sales_daily_dirty").fetch_one(&pool).await.unwrap();
    assert_eq!(dirty, 0);
    assert_eq!(refresh(&pool, TZ, Some(&range)).await.unwrap(), 0, "nada pendiente");

    // Importar: más ventas (incluso en un día ya resumido).
    seed(&pool, v, 300, 120).await;
    assert_same(&pool, TZ, "tras importar").await;

    // Editar: cambia cantidad y precio de renglones, y el total de la venta.
    sqlx::query("UPDATE sale_items SET quantity = quantity + 1, unit_price = unit_price + 100 WHERE sale_id % 17 = 0").execute(&pool).await.unwrap();
    sqlx::query("UPDATE sales SET total = total + 250, subtotal = subtotal + 250 WHERE id % 17 = 0 AND total <> 0").execute(&pool).await.unwrap();
    assert_same(&pool, TZ, "tras editar").await;

    // Anular y devolver: cambian de estado ventas completadas.
    sqlx::query("UPDATE sales SET status = 'cancelled', voided_at = NOW(), void_reason = 'x', voided_by = 'perf' WHERE id % 23 = 0 AND status = 'completed'").execute(&pool).await.unwrap();
    sqlx::query("UPDATE sales SET status = 'refunded', voided_at = NOW(), void_reason = 'x', voided_by = 'perf' WHERE id % 31 = 0 AND status = 'completed'").execute(&pool).await.unwrap();
    assert_same(&pool, TZ, "tras anular y devolver").await;

    // Costos: completar costos que faltaban y borrar renglones.
    sqlx::query("UPDATE sale_items SET unit_cost = 1900 WHERE unit_cost IS NULL AND sale_id % 2 = 0").execute(&pool).await.unwrap();
    sqlx::query("DELETE FROM sale_items WHERE sale_id % 41 = 0").execute(&pool).await.unwrap();
    assert_same(&pool, TZ, "tras costos y borrados").await;

    // Mover una venta de día (editar la fecha) y borrar una venta completa.
    sqlx::query("UPDATE sales SET created_at = created_at + INTERVAL '3 days' WHERE id % 19 = 0").execute(&pool).await.unwrap();
    sqlx::query("DELETE FROM sale_items WHERE sale_id = 7").execute(&pool).await.unwrap();
    sqlx::query("DELETE FROM sales WHERE id = 7").execute(&pool).await.unwrap();
    assert_same(&pool, TZ, "tras mover y borrar").await;
}

#[sqlx::test(migrations = "./migrations")]
async fn changing_the_timezone_rebuilds_and_a_full_rebuild_is_idempotent(pool: PgPool) {
    let v = variant(&pool).await;
    seed(&pool, v, 1_500, 500).await;
    assert_same(&pool, TZ, "Bogotá").await;
    let before = dump(&pool).await;
    assert!(!before.is_empty());

    // Reconstruir desde cero deja exactamente lo mismo.
    let days = rebuild_all(&pool, TZ).await.unwrap();
    let summary_days: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sales_daily_summary").fetch_one(&pool).await.unwrap();
    assert_eq!(days as i64, summary_days);
    assert_eq!(dump(&pool).await, before);

    // Otra zona: los límites del día cambian y el resumen se reconstruye solo.
    assert_same(&pool, "Asia/Tokyo", "Tokio").await;
    assert_same(&pool, TZ, "de vuelta a Bogotá").await;
    assert_eq!(dump(&pool).await, before);
}

#[sqlx::test(migrations = "./migrations")]
async fn short_ranges_stay_direct_and_empty_data_gives_zeros(pool: PgPool) {
    let empty = DateRange { from: d(2025, 1, 1), to: d(2026, 12, 31) };
    assert_same(&pool, TZ, "sin ventas").await;
    let kpis = fetch_sales_kpis(&pool, &empty, TZ, 0).await.unwrap();
    assert_eq!((kpis.tickets, kpis.gross_sales), (0, 0));
    let v = variant(&pool).await;
    seed(&pool, v, 200, 40).await;
    let short = DateRange { from: d(2025, 1, 5), to: d(2025, 1, 20) };
    assert_eq!(fetch_sales_kpis(&pool, &short, TZ, 0).await.unwrap(), fetch_sales_kpis_direct(&pool, &short, TZ, 0).await.unwrap());
    // Un rango corto no recalcula nada del resumen.
    let pending: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sales_daily_dirty").fetch_one(&pool).await.unwrap();
    assert!(pending > 0);
}

/// Volumen real (3 años, 157.000 ventas): se corre a mano. Mide y exige igualdad.
#[sqlx::test(migrations = "./migrations")]
#[ignore = "volumen: correr a mano con --ignored --nocapture"]
async fn volume_157k_sales_equal_and_faster(pool: PgPool) {
    let v = variant(&pool).await;
    seed(&pool, v, 157_000, 1_095).await;
    sqlx::query("ANALYZE").execute(&pool).await.unwrap();
    let range = DateRange { from: d(2025, 1, 1), to: d(2027, 12, 31) };
    let t = std::time::Instant::now();
    let direct = fetch_sales_kpis_direct(&pool, &range, TZ, 0).await.unwrap();
    let direct_ms = t.elapsed().as_millis();
    let t = std::time::Instant::now();
    let first = fetch_sales_kpis(&pool, &range, TZ, 0).await.unwrap();
    let first_ms = t.elapsed().as_millis();
    let t = std::time::Instant::now();
    let again = fetch_sales_kpis(&pool, &range, TZ, 0).await.unwrap();
    let again_ms = t.elapsed().as_millis();
    println!("KPIs 3 años: directo {direct_ms} ms · resumen (1.ª vez, recalcula) {first_ms} ms · resumen {again_ms} ms");
    assert_eq!(direct, first);
    assert_eq!(direct, again);
    let t = std::time::Instant::now();
    let series_direct = fetch_sales_series_direct(&pool, &range, TZ, "month").await.unwrap();
    let sd = t.elapsed().as_millis();
    let t = std::time::Instant::now();
    let series = fetch_sales_series(&pool, &range, TZ, "month").await.unwrap();
    println!("serie mensual 3 años: directo {sd} ms · resumen {} ms", t.elapsed().as_millis());
    assert_eq!(series_direct, series);
}

/// Mide (sin comparar) los demás reportes pesados con 157.000 ventas: decide qué más conviene resumir.
#[sqlx::test(migrations = "./migrations")]
#[ignore = "volumen: correr a mano con --ignored --nocapture"]
async fn volume_157k_other_reports_timing(pool: PgPool) {
    use pos_lib::modules::reports::repository as repo;
    let v = variant(&pool).await;
    seed(&pool, v, 157_000, 1_095).await;
    sqlx::query("ANALYZE").execute(&pool).await.unwrap();
    let range = DateRange { from: d(2025, 1, 1), to: d(2027, 12, 31) };
    macro_rules! time {
        ($name:expr, $fut:expr) => {{
            let t = std::time::Instant::now();
            let _ = $fut.await.unwrap();
            println!("{}: {} ms", $name, t.elapsed().as_millis());
        }};
    }
    time!("por categoría (directo)", repo::fetch_sales_by_category_direct(&pool, &range, TZ));
    time!("por categoría (resumen, recalcula)", repo::fetch_sales_by_category(&pool, &range, TZ));
    time!("por categoría (resumen)", repo::fetch_sales_by_category(&pool, &range, TZ));
    time!("por método de pago", repo::fetch_sales_by_payment_method(&pool, &range, TZ));
    time!("mapa de calor", repo::fetch_sales_heatmap(&pool, &range, TZ));
    time!("capital inmovilizado (1.ª, recalcula)", pos_lib::modules::reports::dormant::dormant_capital(&pool, None, 0, 61));
    time!("capital inmovilizado", pos_lib::modules::reports::dormant::dormant_capital(&pool, None, 0, 61));
    time!("top productos (directo)", repo::fetch_top_products_direct(&pool, &range, TZ, None, 10, RankBy::Revenue));
    time!("top productos (resumen)", repo::fetch_top_products(&pool, &range, TZ, None, 10, RankBy::Revenue));
    time!("top productos por categoría (resumen)", repo::fetch_top_products(&pool, &range, TZ, Some(1), 10, RankBy::Profit));
}
