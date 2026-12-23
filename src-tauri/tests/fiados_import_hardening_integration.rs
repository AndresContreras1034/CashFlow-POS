//! Endurecimiento de la importación de abonos de fiados (R-T1-1 y R-T1-2):
//! idempotencia ante importaciones simultáneas y tope de los abonos huérfanos.

use pos_lib::modules::fiados::import::{ORPHAN_ABANDONED, ORPHAN_RETRY_MAX_PER_PASS};
use pos_lib::modules::sales::workday_import::import_workday_sales;
use serde_json::{json, Value};
use sqlx::PgPool;

const NOT_RECEIVED: &str = "El fiado del abono no se ha recibido";

/// Jornada vacía; `tag` hace únicos el export y el turno.
fn workday(tag: &str) -> Value {
    json!({
        "schema_version": 1,
        "export_id": format!("exp-fh-{tag}"),
        "exported_at": "2026-12-22T18:00:00-05:00",
        "source": { "application": "CashFlow-POS", "device_id": "movil-w1" },
        "worker": { "id": "w1", "name": "Andrés Rojas" },
        "route": null,
        "shift": {
            "id": format!("shift-fh-{tag}"), "opened_at": "2026-12-22T09:00:00-05:00",
            "closed_at": "2026-12-22T17:00:00-05:00", "timezone": "America/Bogota",
            "start_location": null, "end_location": null, "breaks": []
        },
        "cash": null, "customers_registered": [], "visits": [], "sales": []
    })
}

fn credit(id: &str, amount: i64) -> Value {
    json!({ "id": id, "saleId": "sale-1", "storeName": "Tienda La Esquina",
            "date": "2026-12-20", "dueDate": "2026-12-27", "amount": amount })
}

fn payment(id: &str, credit_id: &str, amount: i64) -> Value {
    json!({ "id": id, "creditId": credit_id, "amount": amount, "method": "cash",
            "paidAt": "2026-12-21T10:00:00-05:00" })
}

async fn count(pool: &PgPool, table: &str) -> i64 {
    sqlx::query_scalar(&format!("SELECT COUNT(*) FROM {table}")).fetch_one(pool).await.unwrap()
}

async fn backdate_rejections(pool: &PgPool, days: i32) {
    sqlx::query("UPDATE fiado_import_rejections SET received_at = NOW() - ($1::int * INTERVAL '1 day')")
        .bind(days)
        .execute(pool)
        .await
        .unwrap();
}

/// Importa el fiado `c-1` de 100 000 y deja el escenario listo para los abonos.
async fn with_credit(pool: &PgPool) {
    let mut file = workday("credit");
    file["creditSales"] = json!([credit("c-1", 100_000)]);
    let outcome = import_workday_sales(pool, file).await.unwrap().credit;
    assert_eq!(outcome.credits.stored, 1, "{outcome:?}");
}

#[sqlx::test(migrations = "./migrations")]
async fn the_same_payment_imported_concurrently_is_stored_once_without_errors(pool: PgPool) {
    with_credit(&pool).await;
    let mut first = workday("conc-a");
    first["creditPayments"] = json!([payment("p-1", "c-1", 70_000)]);
    let mut second = workday("conc-b");
    second["creditPayments"] = json!([payment("p-1", "c-1", 70_000)]);

    let (a, b) = tokio::join!(
        import_workday_sales(&pool, first),
        import_workday_sales(&pool, second)
    );
    let (a, b) = (a.unwrap().credit, b.unwrap().credit);

    // Ninguna jornada se aborta ni rechaza el abono: una lo guarda y la otra lo cuenta duplicado.
    assert!(a.rejected.is_empty() && b.rejected.is_empty(), "{a:?} {b:?}");
    assert_eq!(a.payments.stored + b.payments.stored, 1, "{a:?} {b:?}");
    assert_eq!(a.payments.duplicates + b.payments.duplicates, 1, "{a:?} {b:?}");
    assert_eq!(count(&pool, "fiado_payments").await, 1);
    let paid: i64 = sqlx::query_scalar("SELECT COALESCE(SUM(amount), 0)::bigint FROM fiado_payments")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(paid, 70_000);
}

#[sqlx::test(migrations = "./migrations")]
async fn a_recent_orphan_payment_is_retried_and_applied_when_its_fiado_arrives(pool: PgPool) {
    let mut early = workday("orphan-1");
    early["creditPayments"] = json!([payment("p-1", "c-1", 30_000)]);
    let outcome = import_workday_sales(&pool, early).await.unwrap().credit;
    assert_eq!(outcome.payments.stored, 0);
    assert_eq!(outcome.rejected.len(), 1, "{outcome:?}");
    let reason: String = sqlx::query_scalar("SELECT reason FROM fiado_import_rejections")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(reason, NOT_RECEIVED);

    // Un poco antes del tope de 60 días: todavía se reintenta.
    backdate_rejections(&pool, 59).await;
    let mut later = workday("orphan-2");
    later["creditSales"] = json!([credit("c-1", 100_000)]);
    let outcome = import_workday_sales(&pool, later).await.unwrap().credit;
    assert_eq!(outcome.payments.stored, 1, "{outcome:?}");
    assert_eq!(count(&pool, "fiado_payments").await, 1);
    assert_eq!(count(&pool, "fiado_import_rejections").await, 0);
}

#[sqlx::test(migrations = "./migrations")]
async fn an_old_orphan_payment_is_marked_abandoned_kept_and_no_longer_retried(pool: PgPool) {
    let mut early = workday("old-1");
    early["creditPayments"] = json!([payment("p-1", "c-1", 30_000)]);
    import_workday_sales(&pool, early).await.unwrap();
    backdate_rejections(&pool, 61).await;

    // Llega su fiado, pero el abono ya superó el tope: queda abandonado, no se aplica.
    let mut later = workday("old-2");
    later["creditSales"] = json!([credit("c-1", 100_000)]);
    let outcome = import_workday_sales(&pool, later).await.unwrap().credit;
    assert_eq!(outcome.payments.stored, 0, "{outcome:?}");
    assert_eq!(count(&pool, "fiado_payments").await, 0);

    // La fila sigue ahí, con el motivo nuevo y visible y con su `raw` intacto.
    let (reason, raw): (String, Option<Value>) =
        sqlx::query_as("SELECT reason, raw FROM fiado_import_rejections WHERE item_id = 'p-1'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(reason, ORPHAN_ABANDONED);
    assert!(reason.starts_with("Abandonado"), "{reason}");
    assert_eq!(raw.unwrap()["amount"], json!(30_000));

    // Otra importación posterior ya no lo reintenta ni lo toca.
    let mut again = workday("old-3");
    again["creditSales"] = json!([credit("c-2", 5_000)]);
    let outcome = import_workday_sales(&pool, again).await.unwrap().credit;
    assert_eq!(outcome.payments.stored, 0, "{outcome:?}");
    assert_eq!(count(&pool, "fiado_payments").await, 0);
    assert_eq!(count(&pool, "fiado_import_rejections").await, 1);
}

#[sqlx::test(migrations = "./migrations")]
async fn orphan_retries_per_pass_are_capped_oldest_first(pool: PgPool) {
    let total = ORPHAN_RETRY_MAX_PER_PASS + 2;
    // `n` mayor = más antiguo: p-1 y p-2 son los más recientes y deben quedar para la siguiente pasada.
    sqlx::query(
        "INSERT INTO fiado_import_rejections
             (device_id, export_id, kind, item_id, worker_name, reason, raw, received_at)
         SELECT 'movil-w1', 'exp-old', 'payment', 'p-' || n, 'Andrés Rojas',
                'El fiado del abono no se ha recibido',
                jsonb_build_object('id', 'p-' || n, 'creditId', 'c-1', 'amount', 1,
                                   'method', 'cash', 'paidAt', '2026-12-21T10:00:00-05:00'),
                NOW() - (n * INTERVAL '1 minute')
         FROM generate_series(1, $1::int) AS n",
    )
    .bind(total as i32)
    .execute(&pool)
    .await
    .unwrap();

    let mut file = workday("cap");
    file["creditSales"] = json!([credit("c-1", 100_000)]);
    let outcome = import_workday_sales(&pool, file).await.unwrap().credit;
    assert_eq!(outcome.payments.stored as i64, ORPHAN_RETRY_MAX_PER_PASS, "{}", outcome.payments.stored);
    assert_eq!(count(&pool, "fiado_payments").await, ORPHAN_RETRY_MAX_PER_PASS);

    let left: Vec<String> =
        sqlx::query_scalar("SELECT item_id FROM fiado_import_rejections ORDER BY item_id")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(left, vec!["p-1".to_string(), "p-2".to_string()]);
}
