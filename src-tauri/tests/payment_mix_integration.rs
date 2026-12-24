//! R8: mezcla de pago. El resumen debe dar lo mismo que el cálculo directo y cuadrar con las ventas.

use chrono::NaiveDate;
use pos_lib::modules::reports::payment_mix::{mix_totals_direct, payment_mix};
use pos_lib::modules::reports::summary::refresh;
use pos_lib::modules::reports::dto::DateRange;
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

#[sqlx::test(migrations = "./migrations")]
async fn mix_matches_direct_and_adds_up(pool: PgPool) {
    let v = variant(&pool).await;
    seed(&pool, v, 2_500, 400).await;
    attribute(&pool).await;
    for (from, to) in [(d(2024, 12, 1), d(2027, 6, 30)), (d(2025, 3, 1), d(2025, 5, 1)), (d(2025, 6, 10), d(2025, 6, 20))] {
        let report = payment_mix(&pool, from, to, None).await.unwrap();
        let direct = mix_totals_direct(&pool, TZ, from, to).await.unwrap();
        assert_eq!(report.totals, direct, "{from}..{to}");
        // Todo lo vendido se cobró o quedó fiado (sin pagos de más en estos datos).
        assert_eq!(report.totals.cash + report.totals.card + report.totals.transfer + report.totals.credit, report.totals.sales);
        assert_eq!(report.overpaid, 0);
        assert_eq!(report.months.iter().map(|m| m.totals.sales).sum::<i64>(), report.totals.sales);
        assert_eq!(report.months.iter().map(|m| m.totals.credit).sum::<i64>(), report.totals.credit);
        // Por vendedor: las partes suman el todo.
        let mut sum = 0;
        for worker in ["", "ana", "beto"] {
            sum += payment_mix(&pool, from, to, Some(worker)).await.unwrap().totals.sales;
        }
        assert_eq!(sum, report.totals.sales);
    }

    // Pagos de más se muestran, no se esconden.
    sqlx::query("INSERT INTO sale_payments (sale_id, method, amount) SELECT id, 'cash', total + 700 FROM sales WHERE id = (SELECT MIN(id) FROM sales WHERE status = 'completed' AND courtesy_reason IS NULL AND total > 0 AND NOT EXISTS (SELECT 1 FROM sale_payments p WHERE p.sale_id = sales.id))").execute(&pool).await.unwrap();
    let report = payment_mix(&pool, d(2024, 12, 1), d(2027, 6, 30), None).await.unwrap();
    assert_eq!(report.totals, mix_totals_direct(&pool, TZ, d(2024, 12, 1), d(2027, 6, 30)).await.unwrap());
    assert_eq!(report.overpaid, report.totals.cash + report.totals.card + report.totals.transfer + report.totals.credit - report.totals.sales);
    assert!(report.overpaid >= 700);

    // Cobranza efectiva: solo abonos vigentes dentro del rango.
    let customer: i32 = sqlx::query_scalar("INSERT INTO customers (name) VALUES ('T') RETURNING id").fetch_one(&pool).await.unwrap();
    let fiado: i64 = sqlx::query_scalar("INSERT INTO fiados (origin, customer_id, store_name, credit_date, total) VALUES ('pc', $1, 'T', '2025-03-10', 100000) RETURNING id").bind(customer).fetch_one(&pool).await.unwrap();
    for (amount, at, status) in [(10_000, "2025-03-15T15:00:00Z", "active"), (5_000, "2025-03-16T15:00:00Z", "voided"), (7_000, "2026-01-02T15:00:00Z", "active")] {
        sqlx::query("INSERT INTO fiado_payments (fiado_id, amount, paid_at, status, voided_at) VALUES ($1, $2, $3::TIMESTAMPTZ, $4, CASE WHEN $4 = 'voided' THEN NOW() END)")
            .bind(fiado).bind(amount).bind(at).bind(status).execute(&pool).await.unwrap();
    }
    let report = payment_mix(&pool, d(2025, 3, 1), d(2025, 3, 31), None).await.unwrap();
    assert_eq!(report.collected, 10_000);
    assert_eq!(report.collection_bps, Some(((10_000i128 * 20_000 + i128::from(report.totals.credit)) / (i128::from(report.totals.credit) * 2)) as i64));

    // Nada pendiente tras leer el rango.
    let range = DateRange { from: d(2024, 1, 1), to: d(2027, 6, 30) };
    assert_eq!(refresh(&pool, TZ, Some(&range)).await.unwrap(), 0);
    // Rangos inválidos.
    assert!(payment_mix(&pool, d(2025, 3, 31), d(2025, 3, 1), None).await.is_err());
}
