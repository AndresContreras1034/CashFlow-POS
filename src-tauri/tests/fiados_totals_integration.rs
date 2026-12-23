//! ADM-03: los totales de «Me deben» y «Vencido» se suman en la base sobre TODOS los fiados con
//! saldo; la lista se corta en 2.000 filas, el total no.

use chrono::NaiveDate;
use pos_lib::modules::fiados::service::{self, FiadoFilter, MAX_ROWS};
use sqlx::PgPool;

fn today() -> NaiveDate {
    NaiveDate::from_ymd_opt(2026, 12, 22).unwrap()
}

fn pending() -> FiadoFilter {
    FiadoFilter {
        today: today(),
        status: Some("pending".to_string()),
        search: None,
        worker_id: None,
        customer_id: None,
    }
}

async fn customer(pool: &PgPool) -> i32 {
    sqlx::query_scalar("INSERT INTO customers (name, address) VALUES ('Tienda Sol', 'Calle 1') RETURNING id")
        .fetch_one(pool)
        .await
        .unwrap()
}

/// `n` fiados de 1.000: los primeros `overdue` ya vencieron (vencían el 10/12) y el resto vence el 30/12.
async fn bulk(pool: &PgPool, customer_id: i32, n: i32, overdue: i32) {
    sqlx::query(
        "INSERT INTO fiados (origin, customer_id, store_name, credit_date, due_date, total)
         SELECT 'pc', $1, 'Tienda Sol', DATE '2026-12-01',
                CASE WHEN g <= $3 THEN DATE '2026-12-10' ELSE DATE '2026-12-30' END, 1000
           FROM generate_series(1, $2) AS g",
    )
    .bind(customer_id)
    .bind(n)
    .bind(overdue)
    .execute(pool)
    .await
    .unwrap();
}

async fn one(pool: &PgPool, customer_id: i32, total: i64) -> i64 {
    sqlx::query_scalar(
        "INSERT INTO fiados (origin, customer_id, store_name, credit_date, due_date, total)
         VALUES ('pc', $1, 'Tienda Sol', DATE '2026-12-01', DATE '2026-12-10', $2) RETURNING id",
    )
    .bind(customer_id)
    .bind(total)
    .fetch_one(pool)
    .await
    .unwrap()
}

async fn payment(pool: &PgPool, fiado_id: i64, amount: i64) {
    sqlx::query("INSERT INTO fiado_payments (fiado_id, amount, paid_at) VALUES ($1, $2, NOW())")
        .bind(fiado_id)
        .bind(amount)
        .execute(pool)
        .await
        .unwrap();
}

#[sqlx::test(migrations = "./migrations")]
async fn totals_cover_every_open_fiado_even_when_the_list_is_cut_at_2000(pool: PgPool) {
    let c = customer(&pool).await;
    bulk(&pool, c, 2_100, 100).await;

    let list = service::list(&pool, pending()).await.unwrap();
    assert_eq!(list.data.len() as i64, MAX_ROWS);
    assert!(list.truncated, "la lista sí avisa que se cortó");

    let totals = service::totals(&pool, today()).await.unwrap();
    assert_eq!(totals.open_count, 2_100, "cuenta los 2.100, no los 2.000 visibles");
    assert_eq!(totals.balance, 2_100_000);
    assert_eq!((totals.overdue_count, totals.overdue_balance), (100, 100_000));
}

#[sqlx::test(migrations = "./migrations")]
async fn payments_reduce_the_totals_and_paid_or_voided_fiados_do_not_count(pool: PgPool) {
    let c = customer(&pool).await;
    // Vencido con abono parcial: el saldo es lo que falta.
    let partial = one(&pool, c, 10_000).await;
    payment(&pool, partial, 4_000).await;
    // Vencido y pagado del todo: no cuenta.
    let paid = one(&pool, c, 5_000).await;
    payment(&pool, paid, 5_000).await;
    // Anulado: no cuenta.
    let voided = one(&pool, c, 7_000).await;
    sqlx::query("UPDATE fiados SET status = 'voided', voided_at = NOW(), void_reason = 'error' WHERE id = $1")
        .bind(voided)
        .execute(&pool)
        .await
        .unwrap();
    // Un abono anulado no reduce la deuda.
    let with_voided_payment = one(&pool, c, 2_000).await;
    payment(&pool, with_voided_payment, 2_000).await;
    sqlx::query("UPDATE fiado_payments SET status = 'voided', voided_at = NOW(), void_reason = 'error' WHERE fiado_id = $1")
        .bind(with_voided_payment)
        .execute(&pool)
        .await
        .unwrap();

    let totals = service::totals(&pool, today()).await.unwrap();
    assert_eq!(totals.open_count, 2);
    assert_eq!(totals.balance, 6_000 + 2_000);
    assert_eq!((totals.overdue_count, totals.overdue_balance), (2, 8_000));
}

#[sqlx::test(migrations = "./migrations")]
async fn totals_agree_with_the_list_when_nothing_is_cut(pool: PgPool) {
    let c = customer(&pool).await;
    bulk(&pool, c, 50, 7).await;
    let list = service::list(&pool, pending()).await.unwrap();
    assert!(!list.truncated);
    let totals = service::totals(&pool, today()).await.unwrap();
    assert_eq!(totals.balance, list.data.iter().map(|row| row.balance).sum::<i64>());
    assert_eq!(
        totals.overdue_balance,
        list.data.iter().filter(|row| row.status == "overdue").map(|row| row.balance).sum::<i64>()
    );
    assert_eq!(totals.open_count, list.data.len() as i64);
}

#[sqlx::test(migrations = "./migrations")]
async fn no_fiados_means_zero_totals(pool: PgPool) {
    let totals = service::totals(&pool, today()).await.unwrap();
    assert_eq!(
        (totals.balance, totals.overdue_balance, totals.overdue_count, totals.open_count),
        (0, 0, 0, 0)
    );
}
