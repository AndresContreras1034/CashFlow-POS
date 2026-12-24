//! ADM-21: calendario de pagos (nómina + deudas + fiados), solo lectura.

use chrono::{Duration, NaiveDate};
use pos_lib::modules::payments_calendar::{build, EntryKind};
use pos_lib::modules::payroll::service::{save_cycle, SavePayrollCycleDto};
use sqlx::PgPool;
use uuid::Uuid;

async fn today(pool: &PgPool) -> NaiveDate {
    sqlx::query_scalar("SELECT debt_today()").fetch_one(pool).await.unwrap()
}

async fn debt(pool: &PgPool, creditor: &str, amount: i64, due: NaiveDate, today: NaiveDate) -> i32 {
    sqlx::query_scalar(
        "INSERT INTO debts (creditor_name, category, nature, concept, original_amount, issued_on, due_on, idempotency_key)
         VALUES ($1, 'maintenance', 'operating', 'Factura', $2, $3, $4, $5) RETURNING id",
    )
    .bind(creditor)
    .bind(amount)
    .bind(today - Duration::days(30))
    .bind(due)
    .bind(Uuid::new_v4())
    .fetch_one(pool)
    .await
    .unwrap()
}

async fn fiado(pool: &PgPool, customer: i32, total: i64, due: NaiveDate, today: NaiveDate) -> i64 {
    sqlx::query_scalar(
        "INSERT INTO fiados (origin, customer_id, store_name, credit_date, due_date, total)
         VALUES ('pc', $1, 'Tienda Sol', $2, $3, $4) RETURNING id",
    )
    .bind(customer)
    .bind(today - Duration::days(20))
    .bind(due)
    .bind(total)
    .fetch_one(pool)
    .await
    .unwrap()
}

#[sqlx::test(migrations = "./migrations")]
async fn the_calendar_joins_debts_fiados_and_payroll_by_date_without_changing_anything(pool: PgPool) {
    let t = today(&pool).await;
    let customer: i32 = sqlx::query_scalar("INSERT INTO customers (name) VALUES ('Sol') RETURNING id").fetch_one(&pool).await.unwrap();

    // Deudas: una vencida, una próxima, una fuera de la ventana de 30 días y una ya pagada por completo.
    let late = debt(&pool, "Distribuidora Norte", 500_000, t - Duration::days(3), t).await;
    let soon = debt(&pool, "Aseo SA", 120_000, t + Duration::days(5), t).await;
    let _far = debt(&pool, "Lejano", 999, t + Duration::days(200), t).await;
    let paid = debt(&pool, "Pagada", 80_000, t + Duration::days(2), t).await;
    sqlx::query("INSERT INTO debt_payments (debt_id, amount, paid_on, method, idempotency_key) VALUES ($1, 80000, $2, 'cash', $3)").bind(paid).bind(t).bind(Uuid::new_v4()).execute(&pool).await.unwrap();

    // Fiados: dos vencidos (uno con abono parcial), uno que vence en 4 días y uno ya saldado.
    let f1 = fiado(&pool, customer, 1_000, t - Duration::days(2), t).await;
    fiado(&pool, customer, 500, t - Duration::days(5), t).await;
    fiado(&pool, customer, 700, t + Duration::days(4), t).await;
    let settled = fiado(&pool, customer, 300, t + Duration::days(1), t).await;
    sqlx::query("INSERT INTO fiado_payments (fiado_id, amount, paid_at) VALUES ($1, 400, NOW())").bind(f1).execute(&pool).await.unwrap();
    sqlx::query("INSERT INTO fiado_payments (fiado_id, amount, paid_at) VALUES ($1, 300, NOW())").bind(settled).execute(&pool).await.unwrap();

    // Nómina: el período termina el día 28 (inclusive).
    save_cycle(&pool, SavePayrollCycleDto { mode: "pay_day".into(), days: None, anchor: None, pay_day: Some(28) }).await.unwrap();

    let counts_before: (i64, i64, i64) = sqlx::query_as("SELECT (SELECT COUNT(*) FROM debts), (SELECT COUNT(*) FROM fiados), (SELECT COUNT(*) FROM audit_events)")
        .fetch_one(&pool)
        .await
        .unwrap();
    let cal = build(&pool, 30).await.unwrap();
    assert_eq!(cal.today, t);
    assert_eq!(cal.until, t + Duration::days(30));

    let debts: Vec<(i32, i64, bool)> = cal.entries.iter().filter(|e| e.kind == EntryKind::Debt).map(|e| (e.debt_id.unwrap(), e.amount.unwrap(), e.overdue)).collect();
    assert_eq!(debts, vec![(late, 500_000, true), (soon, 120_000, false)], "ni la lejana ni la pagada");
    assert_eq!(cal.to_pay_total, 620_000);

    let fiados: Vec<(i64, i64, bool)> = cal.entries.iter().filter(|e| e.kind == EntryKind::Fiado).map(|e| (e.count, e.amount.unwrap(), e.overdue)).collect();
    // Vencidos agrupados: (1.000 − 400) + 500 = 1.100 en 2 fiados; luego el que vence en 4 días.
    assert_eq!(fiados, vec![(2, 1_100, true), (1, 700, false)]);
    assert_eq!(cal.to_collect_total, 1_800);

    let payroll: Vec<NaiveDate> = cal.entries.iter().filter(|e| e.kind == EntryKind::Payroll).map(|e| e.date).collect();
    assert!(!payroll.is_empty() && payroll.iter().all(|d| *d >= t && *d <= cal.until));
    assert!(payroll.iter().all(|d| chrono::Datelike::day(d) == 28), "el pago cae el día 28");

    // Ordenado por fecha, y no cambió nada.
    assert!(cal.entries.windows(2).all(|w| w[0].date <= w[1].date));
    let counts_after: (i64, i64, i64) = sqlx::query_as("SELECT (SELECT COUNT(*) FROM debts), (SELECT COUNT(*) FROM fiados), (SELECT COUNT(*) FROM audit_events)")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(counts_before, counts_after);
}

#[sqlx::test(migrations = "./migrations")]
async fn without_a_payroll_cycle_or_data_the_calendar_is_empty(pool: PgPool) {
    let cal = build(&pool, 30).await.unwrap();
    assert!(cal.entries.is_empty());
    assert_eq!((cal.to_pay_total, cal.to_collect_total), (0, 0));
    // El rango se limita a 1..=90.
    assert_eq!(build(&pool, 10_000).await.unwrap().until, cal.today + Duration::days(90));
}
