//! H4: repetir la misma orden de abono (reintento, respuesta perdida) no cobra dos veces.

use chrono::NaiveDate;
use pos_lib::modules::fiados::service::{self, CreateFiadoDto, CustomerPaymentDto, PaymentDto};
use sqlx::PgPool;
use uuid::Uuid;

fn day() -> NaiveDate {
    NaiveDate::from_ymd_opt(2026, 12, 20).unwrap()
}

async fn customer(pool: &PgPool) -> i32 {
    sqlx::query_scalar("INSERT INTO customers (name) VALUES ('Tienda Sol') RETURNING id").fetch_one(pool).await.unwrap()
}

async fn fiado(pool: &PgPool, customer_id: i32, amount: i64) -> i64 {
    let dto = CreateFiadoDto { customer_id, amount, credit_date: day(), due_date: None, worker_id: None, note: None, performed_by: None };
    service::create(pool, dto, day()).await.unwrap()
}

fn pay(amount: i64, key: Option<Uuid>) -> PaymentDto {
    PaymentDto { amount, method: None, note: None, performed_by: None, idempotency_key: key }
}

fn pay_customer(amount: i64, key: Option<Uuid>) -> CustomerPaymentDto {
    CustomerPaymentDto { amount, method: None, note: None, performed_by: None, idempotency_key: key }
}

/// (abonos, suma abonada, eventos de auditoría de abonos)
async fn stored(pool: &PgPool) -> (i64, i64, i64) {
    sqlx::query_as(
        "SELECT COUNT(*), COALESCE(SUM(amount), 0)::bigint,
                (SELECT COUNT(*) FROM audit_events WHERE action IN ('fiado.payment', 'fiado.customer_payment'))
           FROM fiado_payments",
    )
    .fetch_one(pool)
    .await
    .unwrap()
}

#[sqlx::test(migrations = "./migrations")]
async fn retrying_a_payment_returns_the_first_one(pool: PgPool) {
    let c = customer(&pool).await;
    let id = fiado(&pool, c, 100_000).await;
    let key = Some(Uuid::new_v4());
    let first = service::register_payment(&pool, id, pay(30_000, key)).await.unwrap();
    let retry = service::register_payment(&pool, id, pay(30_000, key)).await.unwrap();
    assert_eq!(first, retry);
    assert_eq!(stored(&pool).await, (1, 30_000, 1));
    // Otra orden igual (otra clave) sí es otro abono.
    service::register_payment(&pool, id, pay(30_000, Some(Uuid::new_v4()))).await.unwrap();
    assert_eq!(stored(&pool).await, (2, 60_000, 2));
}

#[sqlx::test(migrations = "./migrations")]
async fn retrying_the_payment_that_settled_the_fiado_is_not_an_error(pool: PgPool) {
    let c = customer(&pool).await;
    let id = fiado(&pool, c, 50_000).await;
    let key = Some(Uuid::new_v4());
    let first = service::register_payment(&pool, id, pay(50_000, key)).await.unwrap();
    assert_eq!(service::register_payment(&pool, id, pay(50_000, key)).await.unwrap(), first);
    assert_eq!(stored(&pool).await, (1, 50_000, 1));
}

#[sqlx::test(migrations = "./migrations")]
async fn retrying_a_customer_payment_returns_the_same_split(pool: PgPool) {
    let c = customer(&pool).await;
    fiado(&pool, c, 30_000).await;
    fiado(&pool, c, 50_000).await;
    let key = Some(Uuid::new_v4());
    let first = service::register_customer_payment(&pool, c, pay_customer(40_000, key)).await.unwrap();
    let retry = service::register_customer_payment(&pool, c, pay_customer(40_000, key)).await.unwrap();
    assert_eq!(first.allocations, retry.allocations);
    assert_eq!((retry.balance_after, retry.applied), (40_000, true));
    assert_eq!(stored(&pool).await, (2, 40_000, 1));
}

#[sqlx::test(migrations = "./migrations")]
async fn the_same_key_with_other_data_is_rejected(pool: PgPool) {
    let c = customer(&pool).await;
    let id = fiado(&pool, c, 100_000).await;
    let other = fiado(&pool, c, 100_000).await;
    let key = Some(Uuid::new_v4());
    service::register_payment(&pool, id, pay(10_000, key)).await.unwrap();
    assert!(service::register_payment(&pool, id, pay(20_000, key)).await.is_err());
    assert!(service::register_payment(&pool, other, pay(10_000, key)).await.is_err());
    assert!(service::register_customer_payment(&pool, c, pay_customer(10_000, key)).await.is_err());
    assert_eq!(stored(&pool).await, (1, 10_000, 1));
}

#[sqlx::test(migrations = "./migrations")]
async fn a_failed_payment_does_not_burn_its_key(pool: PgPool) {
    let c = customer(&pool).await;
    let id = fiado(&pool, c, 10_000).await;
    let key = Some(Uuid::new_v4());
    assert!(service::register_payment(&pool, id, pay(20_000, key)).await.is_err(), "supera el saldo");
    let kept: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM fiado_payment_requests").fetch_one(&pool).await.unwrap();
    assert_eq!(kept, 0);
    service::register_payment(&pool, id, pay(5_000, key)).await.unwrap();
    assert_eq!(stored(&pool).await, (1, 5_000, 1));
}

#[sqlx::test(migrations = "./migrations")]
async fn two_simultaneous_sends_register_one_payment(pool: PgPool) {
    let c = customer(&pool).await;
    let id = fiado(&pool, c, 100_000).await;
    let key = Some(Uuid::new_v4());
    let (a, b) = tokio::join!(
        service::register_payment(&pool, id, pay(30_000, key)),
        service::register_payment(&pool, id, pay(30_000, key)),
    );
    assert_eq!(a.unwrap(), b.unwrap());
    assert_eq!(stored(&pool).await, (1, 30_000, 1));
}
