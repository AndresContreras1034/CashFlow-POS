//! ADM-09: abono por cliente repartido al fiado más viejo primero, con suma exacta.

use chrono::NaiveDate;
use pos_lib::modules::fiados::service::{
    self, CreateFiadoDto, CustomerPaymentDto, PaymentDto, VoidDto,
};
use sqlx::PgPool;

fn day(d: u32) -> NaiveDate {
    NaiveDate::from_ymd_opt(2026, 12, d).unwrap()
}

async fn customer(pool: &PgPool, name: &str) -> i32 {
    sqlx::query_scalar("INSERT INTO customers (name) VALUES ($1) RETURNING id").bind(name).fetch_one(pool).await.unwrap()
}

async fn fiado(pool: &PgPool, customer_id: i32, amount: i64, credit_day: u32) -> i64 {
    service::create(
        pool,
        CreateFiadoDto { customer_id, amount, credit_date: day(credit_day), due_date: None, worker_id: None, note: None, performed_by: Some("andres".into()) },
        day(22),
    )
    .await
    .unwrap()
}

fn pay(amount: i64) -> CustomerPaymentDto {
    CustomerPaymentDto { amount, method: None, note: None, performed_by: Some("andres".into()), idempotency_key: None }
}

async fn balance(pool: &PgPool, id: i64) -> i64 {
    service::get(pool, id, day(22)).await.unwrap().fiado.balance
}

async fn payments(pool: &PgPool) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM fiado_payments").fetch_one(pool).await.unwrap()
}

#[sqlx::test(migrations = "./migrations")]
async fn the_oldest_fiado_is_paid_first_and_the_parts_add_up(pool: PgPool) {
    let c = customer(&pool, "Tienda Sol").await;
    // Creados fuera de orden: manda la fecha del fiado, no el orden de captura.
    let newest = fiado(&pool, c, 20_000, 9).await;
    let oldest = fiado(&pool, c, 30_000, 1).await;
    let middle = fiado(&pool, c, 50_000, 5).await;

    let preview = service::preview_customer_payment(&pool, c, 70_001).await.unwrap();
    assert_eq!((preview.total_balance, preview.balance_after, preview.applied), (100_000, 29_999, false));
    assert_eq!(payments(&pool).await, 0, "la vista previa no escribe");

    let plan = service::register_customer_payment(&pool, c, pay(70_001)).await.unwrap();
    assert!(plan.applied);
    let shape: Vec<(i64, i64, i64)> = plan.allocations.iter().map(|a| (a.fiado_id, a.applied, a.balance_after)).collect();
    assert_eq!(shape, vec![(oldest, 30_000, 0), (middle, 40_001, 9_999)]);
    assert!(plan.allocations.iter().all(|a| a.payment_id.is_some()));
    assert_eq!(plan.allocations.iter().map(|a| a.applied).sum::<i64>(), 70_001, "suma exacta");
    assert_eq!((balance(&pool, oldest).await, balance(&pool, middle).await, balance(&pool, newest).await), (0, 9_999, 20_000));
    let stored: i64 = sqlx::query_scalar("SELECT SUM(amount)::bigint FROM fiado_payments").fetch_one(&pool).await.unwrap();
    assert_eq!(stored, 70_001);
    let audited: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM audit_events WHERE action = 'fiado.customer_payment'").fetch_one(&pool).await.unwrap();
    assert_eq!(audited, 1);

    // El resto cierra lo que queda, respetando el orden.
    let rest = service::register_customer_payment(&pool, c, pay(29_999)).await.unwrap();
    assert_eq!(rest.balance_after, 0);
    assert_eq!(balance(&pool, middle).await + balance(&pool, newest).await, 0);
}

#[sqlx::test(migrations = "./migrations")]
async fn more_than_the_customer_owes_is_rejected_and_nothing_is_written(pool: PgPool) {
    let c = customer(&pool, "Tienda Sol").await;
    fiado(&pool, c, 10_000, 1).await;
    fiado(&pool, c, 5_000, 2).await;
    let error = service::register_customer_payment(&pool, c, pay(15_001)).await.unwrap_err().to_string();
    assert!(error.contains("supera lo que debe") && error.contains("15000"), "{error}");
    assert!(service::preview_customer_payment(&pool, c, 15_001).await.is_err());
    assert!(service::register_customer_payment(&pool, c, pay(0)).await.is_err());
    assert!(service::register_customer_payment(&pool, c, CustomerPaymentDto { method: Some("cheque".into()), ..pay(1_000) }).await.is_err());
    assert_eq!(payments(&pool).await, 0);
    // Exactamente lo que debe: salda todo.
    let plan = service::register_customer_payment(&pool, c, pay(15_000)).await.unwrap();
    assert_eq!((plan.balance_after, plan.allocations.len()), (0, 2));
}

#[sqlx::test(migrations = "./migrations")]
async fn other_customers_voided_fiados_and_paid_ones_are_left_alone(pool: PgPool) {
    let a = customer(&pool, "A").await;
    let b = customer(&pool, "B").await;
    let voided = fiado(&pool, a, 90_000, 1).await;
    service::void(&pool, voided, VoidDto { reason: "error".into(), performed_by: None }).await.unwrap();
    let settled = fiado(&pool, a, 10_000, 2).await;
    service::register_payment(&pool, settled, PaymentDto { amount: 10_000, method: None, note: None, performed_by: None, idempotency_key: None }).await.unwrap();
    let live = fiado(&pool, a, 8_000, 3).await;
    let other = fiado(&pool, b, 8_000, 1).await;
    let plan = service::register_customer_payment(&pool, a, pay(8_000)).await.unwrap();
    assert_eq!(plan.total_balance, 8_000);
    assert_eq!(plan.allocations.len(), 1);
    assert_eq!(balance(&pool, live).await, 0);
    assert_eq!(balance(&pool, other).await, 8_000);
    // Sin nada que deber: mensaje claro.
    let error = service::register_customer_payment(&pool, a, pay(1)).await.unwrap_err().to_string();
    assert!(error.contains("no tiene fiados con saldo"), "{error}");
}

#[sqlx::test(migrations = "./migrations")]
async fn a_voided_payment_gives_the_balance_back_to_the_oldest(pool: PgPool) {
    let c = customer(&pool, "Tienda Sol").await;
    let old = fiado(&pool, c, 10_000, 1).await;
    let new = fiado(&pool, c, 10_000, 2).await;
    let plan = service::register_customer_payment(&pool, c, pay(10_000)).await.unwrap();
    let payment = plan.allocations[0].payment_id.unwrap();
    service::void_payment(&pool, payment, VoidDto { reason: "se equivocó".into(), performed_by: None }).await.unwrap();
    assert_eq!((balance(&pool, old).await, balance(&pool, new).await), (10_000, 10_000));
    let again = service::preview_customer_payment(&pool, c, 5_000).await.unwrap();
    assert_eq!(again.allocations[0].fiado_id, old);
}

#[sqlx::test(migrations = "./migrations")]
async fn two_simultaneous_payments_never_exceed_the_debt(pool: PgPool) {
    let c = customer(&pool, "Tienda Sol").await;
    fiado(&pool, c, 10_000, 1).await;
    fiado(&pool, c, 10_000, 2).await;
    let (x, y) = tokio::join!(
        service::register_customer_payment(&pool, c, pay(15_000)),
        service::register_customer_payment(&pool, c, pay(15_000)),
    );
    assert_eq!([x.is_ok(), y.is_ok()].iter().filter(|ok| **ok).count(), 1, "solo uno cabe en 20.000");
    let stored: i64 = sqlx::query_scalar("SELECT SUM(amount)::bigint FROM fiado_payments").fetch_one(&pool).await.unwrap();
    assert_eq!(stored, 15_000);
}
