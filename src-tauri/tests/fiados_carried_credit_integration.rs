//! Un celular nuevo (o quien toma la ruta) ve los fiados abiertos de sus tiendas y puede cobrarlos.

use pos_lib::modules::fiados::import::{import_from_payload, Source};
use pos_lib::modules::sales::workday_import::inventory_snapshot;
use serde_json::json;
use sqlx::PgPool;

async fn import(pool: &PgPool, device: &str, worker: &str, payload: serde_json::Value) -> usize {
    let mut tx = pool.begin().await.unwrap();
    let export_id = format!("exp-{device}");
    let source = Source { device_id: device, export_id: &export_id, worker_id: worker, worker_name: worker };
    let outcome = import_from_payload(&mut tx, &source, &payload, &Default::default()).await;
    tx.commit().await.unwrap();
    outcome.payments.stored
}

fn payment(id: &str, amount: i64) -> serde_json::Value {
    json!({"creditPayments": [{"id": id, "creditId": "cr-1", "amount": amount, "paidAt": "2027-01-05T10:00:00-05:00"}]})
}

#[sqlx::test(migrations = "./migrations")]
async fn otro_celular_ve_y_cobra_el_fiado_de_la_ruta(pool: PgPool) {
    sqlx::query("INSERT INTO field_workers (id, name) VALUES ('w1', 'Ana'), ('w2', 'Beto'), ('w3', 'Caro')")
        .execute(&pool).await.unwrap();
    let customer: i32 = sqlx::query_scalar("INSERT INTO customers (name) VALUES ('Tienda Sol') RETURNING id")
        .fetch_one(&pool).await.unwrap();
    sqlx::query("INSERT INTO route_assignments (customer_id, worker_id) VALUES ($1, 'w2')")
        .bind(customer).execute(&pool).await.unwrap();
    sqlx::query(
        "INSERT INTO fiados (origin, device_id, source_credit_id, worker_id, worker_name, customer_id, store_name,
                             credit_date, total, created_by)
         VALUES ('movil', 'viejo', 'cr-1', 'w1', 'Ana', $1, 'Tienda Sol', DATE '2026-12-01', 10000, 'Ana')",
    )
    .bind(customer).execute(&pool).await.unwrap();

    let carried = inventory_snapshot(&pool).await.unwrap().carried_credits;
    assert_eq!(carried.len(), 1);
    assert_eq!((carried[0].worker_id.as_str(), carried[0].amount), ("w2", 10000));

    // Quien no tiene la tienda ni fio no puede abonar.
    assert_eq!(import(&pool, "ajeno", "w3", payment("p0", 1000)).await, 0);
    assert_eq!(import(&pool, "nuevo", "w2", payment("p1", 4000)).await, 1);

    let snapshot = inventory_snapshot(&pool).await.unwrap();
    assert_eq!(snapshot.carried_credits[0].amount, 6000);
    assert_eq!(snapshot.carried_credits[0].payment_ids, vec!["p1".to_string()]);
    // El celular que fio también debe ver la deuda bajada.
    assert_eq!(snapshot.credit_adjustments[0].amount, 4000);
}

#[sqlx::test(migrations = "./migrations")]
async fn dar_por_perdido_deja_el_saldo_en_cero_y_conserva_lo_abonado(pool: PgPool) {
    use pos_lib::modules::fiados::service::{self, CreateFiadoDto, PaymentDto, VoidDto};
    let customer: i32 = sqlx::query_scalar("INSERT INTO customers (name) VALUES ('Tienda Sol') RETURNING id")
        .fetch_one(&pool).await.unwrap();
    let day = chrono::NaiveDate::from_ymd_opt(2026, 12, 20).unwrap();
    let dto = CreateFiadoDto { customer_id: customer, amount: 10_000, credit_date: day, due_date: None, worker_id: None, note: None, performed_by: None };
    let id = service::create(&pool, dto, day).await.unwrap();
    service::register_payment(&pool, id, PaymentDto { amount: 3_000, method: None, note: None, performed_by: None, idempotency_key: None }).await.unwrap();
    service::write_off(&pool, id, VoidDto { reason: "cerró".into(), performed_by: None }).await.unwrap();
    let (balance, paid): (i64, i64) = sqlx::query_as(
        "SELECT total - returned - (SELECT SUM(amount)::bigint FROM fiado_payments WHERE fiado_id = f.id),
                (SELECT SUM(amount)::bigint FROM fiado_payments WHERE fiado_id = f.id) FROM fiados f WHERE id = $1",
    )
    .bind(id).fetch_one(&pool).await.unwrap();
    assert_eq!((balance, paid), (0, 3_000));
    assert!(service::write_off(&pool, id, VoidDto { reason: "otra".into(), performed_by: None }).await.is_err());
}
