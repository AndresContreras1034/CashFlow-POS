//! Endurecimiento de la importación de abonos de fiados (R-T1-1 y R-T1-2):
//! idempotencia ante importaciones simultáneas y tope de los abonos huérfanos.

use pos_lib::modules::sales::workday_import::import_workday_sales;
use serde_json::{json, Value};
use sqlx::PgPool;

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
