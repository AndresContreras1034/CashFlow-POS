//! R1: fiados envejecidos y riesgo por tienda; el total debe cuadrar con la pantalla Fiados.

use chrono::{Duration, NaiveDate};
use pos_lib::modules::fiados::service as fiados;
use pos_lib::modules::reports::receivables::{aging, Risk};
use sqlx::PgPool;

async fn today(pool: &PgPool) -> NaiveDate {
    sqlx::query_scalar("SELECT debt_today()").fetch_one(pool).await.unwrap()
}

async fn customer(pool: &PgPool, name: &str) -> i32 {
    sqlx::query_scalar("INSERT INTO customers (name) VALUES ($1) RETURNING id").bind(name).fetch_one(pool).await.unwrap()
}

async fn fiado(pool: &PgPool, customer: i32, days_old: i64, due_in: Option<i64>, total: i64, t: NaiveDate) -> i64 {
    sqlx::query_scalar(
        "INSERT INTO fiados (origin, customer_id, store_name, worker_id, worker_name, credit_date, due_date, total)
         VALUES ('pc', $1, 'Tienda', 'ana', 'Ana', $2, $3, $4) RETURNING id",
    )
    .bind(customer)
    .bind(t - Duration::days(days_old))
    .bind(due_in.map(|d| t + Duration::days(d)))
    .bind(total)
    .fetch_one(pool)
    .await
    .unwrap()
}

async fn pay(pool: &PgPool, fiado: i64, amount: i64, status: &str) {
    sqlx::query("INSERT INTO fiado_payments (fiado_id, amount, paid_at, status, voided_at) VALUES ($1, $2, NOW(), $3, CASE WHEN $3 = 'voided' THEN NOW() END)")
        .bind(fiado)
        .bind(amount)
        .bind(status)
        .execute(pool)
        .await
        .unwrap();
}

async fn sale(pool: &PgPool, customer: i32, total: i64, days_ago: i64) {
    sqlx::query("INSERT INTO sales (customer_id, subtotal, tax, discount, total, status, created_by, created_at, gross_semantics) VALUES ($1, $2, 0, 0, $2, 'completed', 't', NOW() - make_interval(days => $3::int), TRUE)")
        .bind(customer)
        .bind(total)
        .bind(days_ago as i32)
        .execute(pool)
        .await
        .unwrap();
}

#[sqlx::test(migrations = "./migrations")]
async fn buckets_risk_and_the_total_match_the_fiados_screen(pool: PgPool) {
    let t = today(&pool).await;
    let sol = customer(&pool, "Tienda Sol").await; // deuda vieja → rojo
    let luna = customer(&pool, "Tienda Luna").await; // 31-60 → ámbar
    let mar = customer(&pool, "Tienda Mar").await; // reciente, al día → verde
    let caro = customer(&pool, "Tienda Cara").await; // reciente pero debe muchos meses de lo que compra → rojo

    let f_old = fiado(&pool, sol, 90, Some(-60), 10_000, t).await;
    pay(&pool, f_old, 4_000, "active").await; // saldo 6.000
    pay(&pool, f_old, 500, "voided").await; // un abono anulado no cuenta
    fiado(&pool, sol, 5, None, 1_000, t).await;
    fiado(&pool, luna, 40, None, 2_000, t).await;
    let paid = fiado(&pool, luna, 10, None, 800, t).await;
    pay(&pool, paid, 800, "active").await; // saldada: no entra
    fiado(&pool, mar, 3, Some(10), 500, t).await;
    fiado(&pool, caro, 20, None, 9_000, t).await;
    for customer in [sol, luna, mar] {
        sale(&pool, customer, 120_000, 100).await; // 120.000 en 12 meses = 10.000 al mes
    }
    sale(&pool, caro, 12_000, 30).await; // 1.000 al mes: debe 9 meses

    let report = aging(&pool, None, false, 0).await.unwrap();
    assert_eq!(report.buckets.iter().map(|b| (b.amount, b.count)).collect::<Vec<_>>(), vec![(1_500, 2), (9_000, 1), (2_000, 1), (6_000, 1)]);
    assert_eq!(report.total_debt, 18_500);
    assert_eq!(report.total_fiados, 5);

    // Cuadre con la pantalla Fiados.
    let totals = fiados::totals(&pool, t).await.unwrap();
    assert_eq!(report.total_debt, totals.balance);

    let order: Vec<(i32, Risk)> = report.stores.iter().map(|s| (s.customer_id.unwrap(), s.risk)).collect();
    // Rojos primero (mayor deuda antes), luego ámbar, luego verde.
    assert_eq!(order, vec![(caro, Risk::Red), (sol, Risk::Red), (luna, Risk::Amber), (mar, Risk::Green)]);
    let sol_row = &report.stores[1];
    assert_eq!((sol_row.debt, sol_row.buckets, sol_row.overdue, sol_row.max_days), (7_000, [1_000, 0, 0, 6_000], 6_000, 90));
    assert_eq!(sol_row.reason, "Tiene deuda de más de 60 días");
    // Abonado sobre lo fiado de la historia: 4.000 de 11.000 (36,36 %).
    assert_eq!(sol_row.paid_ratio_bps, Some(3_636));
    let caro_row = &report.stores[0];
    assert_eq!((caro_row.sales_12m, caro_row.months_owed_x100), (12_000, Some(900)));
    assert_eq!(caro_row.reason, "Debe 9 meses de lo que compra");

    // Filtros: solo vencidos y monto mínimo.
    let overdue = aging(&pool, None, true, 0).await.unwrap();
    assert_eq!(overdue.stores.iter().map(|s| s.customer_id.unwrap()).collect::<Vec<_>>(), vec![sol]);
    assert_eq!((overdue.overdue_amount, overdue.overdue_count), (6_000, 1));
    let big = aging(&pool, None, false, 5_000).await.unwrap();
    assert_eq!(big.stores.len(), 2);
    // Otro vendedor: no hay nada.
    assert!(aging(&pool, Some("beto"), false, 0).await.unwrap().stores.is_empty());
}

#[sqlx::test(migrations = "./migrations")]
async fn voided_fiados_and_unlinked_stores_are_handled(pool: PgPool) {
    let t = today(&pool).await;
    let c = customer(&pool, "Tienda").await;
    let voided = fiado(&pool, c, 10, None, 1_000, t).await;
    sqlx::query("UPDATE fiados SET status = 'voided', voided_at = NOW() WHERE id = $1").bind(voided).execute(&pool).await.unwrap();
    // Tienda del celular sin vincular a un cliente.
    sqlx::query("INSERT INTO fiados (origin, device_id, source_credit_id, store_key, store_name, credit_date, total) VALUES ('movil', 'dev', 'c1', 'tienda-x', 'Tienda X', $1, 700)")
        .bind(t - Duration::days(2))
        .execute(&pool)
        .await
        .unwrap();
    let report = aging(&pool, None, false, 0).await.unwrap();
    assert_eq!(report.total_debt, 700);
    assert_eq!(report.stores.len(), 1);
    assert!(report.stores[0].unlinked);
    assert_eq!(report.stores[0].risk, Risk::Green);
    assert_eq!(report.total_debt, fiados::totals(&pool, t).await.unwrap().balance);
}

/// Volumen: 3.000 tiendas, 40.000 fiados con abonos y 150.000 ventas. Se corre a mano.
#[sqlx::test(migrations = "./migrations")]
#[ignore = "volumen: correr a mano con --ignored --nocapture"]
async fn volume_receivables(pool: PgPool) {
    sqlx::query("INSERT INTO customers (name) SELECT 'c' || g FROM generate_series(1, 3000) g").execute(&pool).await.unwrap();
    sqlx::query(
        "INSERT INTO fiados (origin, customer_id, store_name, worker_id, worker_name, credit_date, due_date, total)
         SELECT 'pc', 1 + g % 3000, 'Tienda', 'ana', 'Ana', debt_today() - (g % 400)::int, debt_today() - (g % 400)::int + 15, 1000 + g % 50 * 100
           FROM generate_series(1, 40000) g",
    )
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query("INSERT INTO fiado_payments (fiado_id, amount, paid_at) SELECT id, total / 2, NOW() FROM fiados WHERE id % 3 = 0").execute(&pool).await.unwrap();
    sqlx::query(
        "INSERT INTO sales (customer_id, subtotal, tax, discount, total, status, created_by, created_at, gross_semantics)
         SELECT 1 + g % 3000, 5000, 0, 0, 5000, 'completed', 't', NOW() - make_interval(days => g % 1000), TRUE FROM generate_series(1, 150000) g",
    )
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query("ANALYZE").execute(&pool).await.unwrap();
    let t = std::time::Instant::now();
    let report = aging(&pool, None, false, 0).await.unwrap();
    println!("fiados por cobrar (3.000 tiendas, 40.000 fiados): {} ms · {} tiendas", t.elapsed().as_millis(), report.stores.len());
    let totals = fiados::totals(&pool, today(&pool).await).await.unwrap();
    assert_eq!(report.total_debt, totals.balance);
}
