//! El resumen diario por vendedor y de devoluciones debe dar EXACTAMENTE lo mismo que el cálculo
//! directo después de importar, atribuir tarde, editar pagos, anular, devolver, anular devoluciones,
//! cambiar de vendedor una jornada y cambiar de zona horaria; y reconstruir desde cero no cambia nada.

use chrono::NaiveDate;
use pos_lib::modules::reports::dto::DateRange;
use pos_lib::modules::reports::sellers::{returns_direct, returns_from_summary, sales_direct, sales_from_summary, SalesAgg};
use pos_lib::modules::reports::summary::{rebuild_all, refresh};
use sqlx::PgPool;

const TZ: &str = "America/Bogota";

fn d(y: i32, m: u32, day: u32) -> NaiveDate {
    NaiveDate::from_ymd_opt(y, m, day).unwrap()
}

async fn variant(pool: &PgPool) -> i32 {
    let category: i32 = sqlx::query_scalar("INSERT INTO categories (name) VALUES ('c') RETURNING id").fetch_one(pool).await.unwrap();
    let product: i32 = sqlx::query_scalar("INSERT INTO products (category_id, name) VALUES ($1, 'p') RETURNING id").bind(category).fetch_one(pool).await.unwrap();
    sqlx::query_scalar("INSERT INTO product_variants (product_id, attributes, price, cost, stock, stock_min) VALUES ($1, '{}'::jsonb, 10000, 4000, 1000000, 1) RETURNING id")
        .bind(product)
        .fetch_one(pool)
        .await
        .unwrap()
}

/// `n` ventas en ~`days` días desde 2025-01-01 (con límites de medianoche local, estados, cortesías,
/// descuentos), cada una con un renglón y pagos mixtos o parciales.
async fn seed(pool: &PgPool, variant: i32, n: i32, days: i32) {
    sqlx::query(
        "INSERT INTO sales (subtotal, tax, discount, total, status, created_by, created_at, courtesy_reason, gross_semantics, voided_at, void_reason, voided_by)
         SELECT 10000 + g % 7 * 1000, g % 5 * 100, g % 3 * 50,
                CASE WHEN g % 20 = 0 THEN 0 ELSE 10000 + g % 7 * 1000 + g % 5 * 100 - g % 3 * 50 END,
                s.st::sale_status, 'perf', s.ts, CASE WHEN g % 20 = 0 THEN 'cortesía' END, TRUE,
                CASE WHEN s.st <> 'completed' THEN s.ts END, CASE WHEN s.st <> 'completed' THEN 'x' END, CASE WHEN s.st <> 'completed' THEN 'perf' END
           FROM generate_series(1, $1) g
           CROSS JOIN LATERAL (SELECT CASE WHEN g % 13 = 0 THEN 'cancelled' WHEN g % 29 = 0 THEN 'refunded' ELSE 'completed' END AS st,
                (TIMESTAMPTZ '2025-01-01 00:00:00+00' + make_interval(days => g % $2)
                   + (CASE g % 4 WHEN 0 THEN INTERVAL '4 hours 59 minutes 59 seconds' WHEN 1 THEN INTERVAL '5 hours'
                                 WHEN 2 THEN INTERVAL '12 hours 30 minutes' ELSE INTERVAL '28 hours 59 minutes 59 seconds' END)) AS ts) s",
    )
    .bind(n)
    .bind(days)
    .execute(pool)
    .await
    .unwrap();
    sqlx::query("INSERT INTO sale_items (sale_id, variant_id, quantity, unit_price, unit_cost, discount, tax, subtotal) SELECT id, $1, 1, 5000, 2000, 0, 0, 5000 FROM sales s WHERE NOT EXISTS (SELECT 1 FROM sale_items i WHERE i.sale_id = s.id)")
        .bind(variant)
        .execute(pool)
        .await
        .unwrap();
    // Pagos: 1/3 todo en efectivo, 1/3 tarjeta + transferencia parcial (queda fiado), 1/3 sin pago (todo fiado).
    sqlx::query(
        "INSERT INTO sale_payments (sale_id, method, amount)
         SELECT id, 'cash', total FROM sales s WHERE total > 0 AND id % 3 = 0 AND NOT EXISTS (SELECT 1 FROM sale_payments p WHERE p.sale_id = s.id)",
    )
    .execute(pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO sale_payments (sale_id, method, amount)
         SELECT id, m, a FROM (SELECT id, 'card'::payment_method AS m, total / 3 AS a FROM sales WHERE total > 0 AND id % 3 = 1
                               UNION ALL SELECT id, 'transfer'::payment_method, total / 4 FROM sales WHERE total > 0 AND id % 3 = 1) x
          WHERE a > 0 AND NOT EXISTS (SELECT 1 FROM sale_payments p WHERE p.sale_id = x.id)",
    )
    .execute(pool)
    .await
    .unwrap();
}

/// Tres jornadas importadas (tres vendedores) y la atribución de ~60 % de las ventas que aún no la tienen.
async fn attribute(pool: &PgPool) {
    for (export, worker) in [("e1", "ana"), ("e2", "beto"), ("e3", "ana")] {
        sqlx::query("INSERT INTO workday_sales_imports (device_id, export_id, shift_id, worker_id, source_application, payload_sha256) VALUES ('dev', $1, $1, $2, 'movil', $1) ON CONFLICT DO NOTHING")
            .bind(export)
            .bind(worker)
            .execute(pool)
            .await
            .unwrap();
    }
    sqlx::query(
        "INSERT INTO imported_workday_sales (device_id, source_sale_id, source_export_id, sale_id, source_invoice)
         SELECT 'dev', 's' || id, 'e' || (1 + id % 3), id, 's' || id FROM sales s
          WHERE id % 5 < 3 AND NOT EXISTS (SELECT 1 FROM imported_workday_sales i WHERE i.sale_id = s.id)",
    )
    .execute(pool)
    .await
    .unwrap();
}

/// Devoluciones confirmadas de ventas completadas (ids múltiplos de 7), cada una con un renglón.
async fn returns(pool: &PgPool, variant: i32) {
    sqlx::query(
        "INSERT INTO sale_returns (idempotency_key, sale_id, return_date, reason_code, total_value, total_tax, total_units, created_by, created_at)
         SELECT gen_random_uuid(), s.id, (s.created_at + INTERVAL '3 days')::DATE, CASE WHEN s.id % 2 = 0 THEN 'damaged' ELSE 'expired' END,
                1500, 0, 1, 't', s.created_at + INTERVAL '3 days'
           FROM sales s WHERE s.status = 'completed' AND s.id % 7 = 0 AND NOT EXISTS (SELECT 1 FROM sale_returns r WHERE r.sale_id = s.id)",
    )
    .execute(pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO sale_return_items (return_id, sale_item_id, variant_id, quantity, destination, value, tax)
         SELECT r.id, (SELECT MIN(i.id) FROM sale_items i WHERE i.sale_id = r.sale_id), $1, 1, CASE WHEN r.id % 2 = 0 THEN 'restock' ELSE 'waste' END, 1500, 0
           FROM sale_returns r WHERE NOT EXISTS (SELECT 1 FROM sale_return_items x WHERE x.return_id = r.id)",
    )
    .bind(variant)
    .execute(pool)
    .await
    .unwrap();
}

fn ranges() -> Vec<(NaiveDate, NaiveDate)> {
    vec![
        (d(2024, 12, 1), d(2027, 6, 30)),
        (d(2025, 3, 1), d(2025, 5, 1)),
        (d(2025, 2, 15), d(2026, 1, 3)),
        (d(2025, 6, 10), d(2025, 9, 30)),
    ]
}

fn sorted(mut rows: Vec<SalesAgg>) -> Vec<SalesAgg> {
    rows.sort_by(|a, b| a.worker_id.cmp(&b.worker_id));
    rows
}

async fn assert_same(pool: &PgPool, tz: &str, what: &str) {
    for (from, to) in ranges() {
        for worker in [None, Some("ana"), Some("")] {
            let direct = sorted(sales_direct(pool, tz, from, to, worker).await.unwrap());
            let summary = sorted(sales_from_summary(pool, tz, from, to, worker).await.unwrap());
            assert_eq!(direct, summary, "ventas {what} {from}..{to} {worker:?}");
            let mut direct = returns_direct(pool, tz, from, to, worker).await.unwrap();
            let mut summary = returns_from_summary(pool, from, to, worker).await.unwrap();
            direct.sort();
            summary.sort();
            direct.retain(|(_, v)| *v != 0);
            summary.retain(|(_, v)| *v != 0);
            assert_eq!(direct, summary, "devoluciones {what} {from}..{to} {worker:?}");
        }
    }
}

async fn dump(pool: &PgPool) -> Vec<String> {
    let mut rows: Vec<String> = sqlx::query_scalar("SELECT s::text FROM sales_daily_seller s ORDER BY day, worker_id").fetch_all(pool).await.unwrap();
    rows.extend(sqlx::query_scalar::<_, String>("SELECT s::text FROM sales_daily_returns s ORDER BY day, worker_id, variant_id, reason_code, destination").fetch_all(pool).await.unwrap());
    rows
}

#[sqlx::test(migrations = "./migrations")]
async fn seller_summary_equals_direct_through_every_kind_of_change(pool: PgPool) {
    let v = variant(&pool).await;
    seed(&pool, v, 3_000, 600).await;
    assert_same(&pool, TZ, "sin vendedores").await;

    // La atribución llega DESPUÉS de crear las ventas (importar jornadas).
    attribute(&pool).await;
    assert_same(&pool, TZ, "tras atribuir").await;
    let summary_rows = dump(&pool).await;
    assert!(summary_rows.iter().any(|r| r.contains("ana")) && summary_rows.iter().any(|r| r.contains("beto")));

    // Devoluciones confirmadas (otro día que el de la venta).
    returns(&pool, v).await;
    assert_same(&pool, TZ, "tras devolver").await;

    // Editar pagos: cambia lo fiado y lo cobrado.
    sqlx::query("UPDATE sale_payments SET amount = amount / 2 WHERE sale_id % 4 = 0").execute(&pool).await.unwrap();
    sqlx::query("DELETE FROM sale_payments WHERE sale_id % 11 = 0").execute(&pool).await.unwrap();
    sqlx::query("INSERT INTO sale_payments (sale_id, method, amount) SELECT id, 'cash', 100 FROM sales WHERE id % 17 = 0 AND total > 100").execute(&pool).await.unwrap();
    assert_same(&pool, TZ, "tras editar pagos").await;

    // Anular una venta con atribución y devoluciones; anular una devolución.
    sqlx::query("UPDATE sales SET status = 'cancelled', voided_at = NOW(), voided_by = 't', void_reason = 'x' WHERE id % 19 = 0 AND status = 'completed'").execute(&pool).await.unwrap();
    sqlx::query("UPDATE sale_returns SET status = 'voided', voided_at = NOW(), voided_by = 't', void_reason = 'x' WHERE id % 3 = 0").execute(&pool).await.unwrap();
    assert_same(&pool, TZ, "tras anular").await;

    // Cambiar de vendedor una jornada completa y mover una venta a otra jornada.
    sqlx::query("UPDATE workday_sales_imports SET worker_id = 'carlos' WHERE export_id = 'e2'").execute(&pool).await.unwrap();
    sqlx::query("UPDATE imported_workday_sales SET source_export_id = 'e1' WHERE sale_id % 23 = 0").execute(&pool).await.unwrap();
    assert_same(&pool, TZ, "tras cambiar de vendedor").await;
    sqlx::query("DELETE FROM imported_workday_sales WHERE sale_id % 29 = 0").execute(&pool).await.unwrap();
    assert_same(&pool, TZ, "tras quitar atribuciones").await;

    // Nuevas ventas y devoluciones en días ya resumidos.
    seed(&pool, v, 400, 100).await;
    attribute(&pool).await;
    returns(&pool, v).await;
    assert_same(&pool, TZ, "tras más ventas").await;

    // Reconstruir desde cero deja exactamente lo mismo, y no queda nada sucio.
    let before = dump(&pool).await;
    let range = DateRange { from: d(2024, 12, 1), to: d(2027, 6, 30) };
    assert_eq!(refresh(&pool, TZ, Some(&range)).await.unwrap(), 0);
    rebuild_all(&pool, TZ).await.unwrap();
    assert_eq!(dump(&pool).await, before);

    // Otra zona horaria: los límites del día cambian y todo se reconstruye solo.
    assert_same(&pool, "Asia/Tokyo", "Tokio").await;
    assert_same(&pool, TZ, "de vuelta a Bogotá").await;
    assert_eq!(dump(&pool).await, before);
}
