//! Anular una venta del celular con fiado (revisión de dinero H1): sin abonos se anula el fiado con ella,
//! con abonos se rechaza y no cambia nada, una venta de contado no cambia, y los saldos quedan cuadrados.
#![allow(dead_code, unused_imports)]

//! de cerrar.


use chrono::NaiveDate;
use pos_lib::modules::payroll::calc::PeriodKind;
use pos_lib::modules::payroll::service::{
    self, SavePayrollProfileDto, SavePayrollSettingsDto,
};
use pos_lib::modules::returns::{
    dto::{CreateReturnDto, ReturnItemDto, VoidReturnDto},
    models::{ReturnDestination, ReturnReason},
    service as returns_service,
};
use uuid::Uuid;
use pos_lib::modules::sales::workday_import::import_workday_sales;
use serde_json::{json, Value};
use sqlx::PgPool;

const BARCODE: &str = "7700000000043";
const PRICE: i64 = 420_000; // $ 4.200

fn day(text: &str) -> NaiveDate {
    text.parse().unwrap()
}

async fn seed(pool: &PgPool) {
    let category_id: i32 =
        sqlx::query_scalar("INSERT INTO categories (name) VALUES ('dulces') RETURNING id")
            .fetch_one(pool)
            .await
            .unwrap();
    let product_id: i32 = sqlx::query_scalar(
        "INSERT INTO products (category_id, name) VALUES ($1, 'Gomitas Trululu 80 g') RETURNING id",
    )
    .bind(category_id)
    .fetch_one(pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO product_variants (product_id, attributes, barcode, price, stock)
         VALUES ($1, '{}'::jsonb, $2, $3, 1000)",
    )
    .bind(product_id)
    .bind(BARCODE)
    .bind(PRICE)
    .execute(pool)
    .await
    .unwrap();
}

/// Jornada de `worker` con una venta de `quantity` unidades a la hora local `time`.
fn workday(worker: &str, date: &str, time: &str, quantity: i64, barcode: &str) -> Value {
    let stamp = format!("{}{}", date.replace('-', ""), time.replace(':', ""));
    let total = PRICE * quantity;
    let store = format!("local:store-{worker}");
    json!({
        "schema_version": 1,
        "export_id": format!("exp-shift-{worker}-{stamp}"),
        "exported_at": format!("{date}T23:59:00-05:00"),
        "source": { "application": "CashFlow-POS", "device_id": format!("movil-{worker}") },
        "worker": { "id": worker, "name": format!("Vendedor {worker}") },
        "route": null,
        "shift": {
            "id": format!("shift-{worker}-{stamp}"),
            "opened_at": format!("{date}T08:00:00-05:00"),
            "closed_at": format!("{date}T23:59:00-05:00"),
            "timezone": "America/Bogota",
            "start_location": null, "end_location": null, "breaks": []
        },
        "cash": null,
        "customers_registered": [{
            "key": store, "registered_at": format!("{date}T08:00:00-05:00"),
            "name": format!("Tienda de {worker}"), "document_type": null, "document_number": null,
            "phone": null, "email": null, "address": "Calle 4", "city": "La Mesa",
            "location": { "latitude": 4.63, "longitude": -74.45 }, "created_by_worker_id": worker
        }],
        "visits": [{
            "id": format!("visit-{worker}-{stamp}"), "sequence": 1, "planned_stop": null,
            "customer_key": store, "customer_name": format!("Tienda de {worker}"),
            "arrived_at": format!("{date}T09:00:00-05:00"), "departed_at": null,
            "checkin_method": "manual", "location": null, "outcome": "invoiced",
            "no_sale_reason": null, "notes": null
        }],
        "sales": [{
            "id": format!("sale-{worker}-{stamp}"), "invoice": format!("{worker}-{stamp}"),
            "visit_id": format!("visit-{worker}-{stamp}"), "customer_key": store,
            "created_at": format!("{date}T{time}:00-05:00"), "observations": null,
            "status": "completed", "subtotal": total, "discount": 0, "tax": 0, "total": total,
            "items": [{
                "barcode": barcode, "name": "Gomitas Trululu 80 g", "quantity": quantity,
                "unit_price": PRICE, "discount": 0, "tax": 0, "subtotal": total
            }],
            "payments": [{ "method": "cash", "amount": total }]
        }],
        "summary": { "visits_count": 1, "sales_count": 1, "sales_total": total }
    })
}

async fn sell(pool: &PgPool, worker: &str, date: &str, time: &str, quantity: i64) {
    import_workday_sales(pool, workday(worker, date, time, quantity, BARCODE))
        .await
        .unwrap();
}

async fn profile(pool: &PgPool, worker: &str, salary: i64, period: &str, commission: bool, bps: Option<i32>) {
    sqlx::query("INSERT INTO field_workers (id, name) VALUES ($1, $1) ON CONFLICT DO NOTHING")
        .bind(worker)
        .execute(pool)
        .await
        .unwrap();
    service::save_profile(
        pool,
        SavePayrollProfileDto {
            worker_id: worker.into(),
            base_salary: salary,
            salary_period: period.into(),
            receives_commission: commission,
            commission_bps: bps,
        },
    )
    .await
    .unwrap();
}

fn settings_dto(method: &str, weekly: i32, biweekly: i32, monthly: i32) -> SavePayrollSettingsDto {
    SavePayrollSettingsDto {
        period_kind: "monthly".into(),
        default_commission_bps: 150,
        proration_method: method.into(),
        days_weekly: weekly,
        days_biweekly: biweekly,
        days_monthly: monthly,
    }
}

/// Venta importada de `worker` el día local `date`: (id de la venta, id de su renglón).
async fn sale_of(pool: &PgPool, worker: &str, date: &str) -> (i32, i32) {
    sqlx::query_as(
        "SELECT s.id, (SELECT MIN(id) FROM sale_items WHERE sale_id = s.id)
         FROM sales s
         JOIN imported_workday_sales i ON i.sale_id = s.id
         JOIN workday_sales_imports x ON x.device_id = i.device_id AND x.export_id = i.source_export_id
         WHERE x.worker_id = $1 AND (s.created_at AT TIME ZONE 'America/Bogota')::DATE = $2::DATE",
    )
    .bind(worker)
    .bind(date)
    .fetch_one(pool)
    .await
    .unwrap()
}

/// Devolución confirmada de `quantity` unidades de esa venta, con fecha `date`,
/// REGISTRADA ahora (la nómina cuenta el momento del registro, no la fecha elegida).
async fn give_back_now(pool: &PgPool, sale_id: i32, item_id: i32, quantity: i32, date: &str) -> i64 {
    returns_service::create_return(
        pool,
        CreateReturnDto {
            idempotency_key: Uuid::new_v4(),
            sale_id,
            route_id: None,
            deliverer_id: None,
            deliverer_name: None,
            return_date: day(date),
            reason_code: ReturnReason::Damaged,
            reason_note: None,
            items: vec![ReturnItemDto {
                sale_item_id: item_id,
                quantity,
                quantity_milli: None,
                destination: ReturnDestination::Restock,
            }],
            created_by: Some("nomina-test".into()),
        },
    )
    .await
    .unwrap()
    .header
    .id
}

/// Igual, pero simula que se registró ese día (mediodía de Bogotá).
async fn give_back(pool: &PgPool, sale_id: i32, item_id: i32, quantity: i32, date: &str) -> i64 {
    let id = give_back_now(pool, sale_id, item_id, quantity, date).await;
    sqlx::query("UPDATE sale_returns SET created_at = ($2 || ' 12:00')::TIMESTAMP AT TIME ZONE 'America/Bogota' WHERE id = $1")
        .bind(id)
        .bind(date)
        .execute(pool)
        .await
        .unwrap();
    id
}

async fn line(pool: &PgPool, kind: PeriodKind, on: &str, worker: &str) -> service::PayrollLine {
    let preview = service::preview(pool, kind, day(on)).await.unwrap();
    preview
        .lines
        .into_iter()
        .find(|l| l.worker_id == worker)
        .unwrap_or_else(|| panic!("{worker} no aparece"))
}


use pos_lib::modules::fiados::service as fiados;
use pos_lib::modules::reports::receivables::aging;
use pos_lib::modules::sales::{dto::VoidSaleDto, models::SaleStatus, service as sales_service};

async fn credit_sale(pool: &PgPool, worker: &str, date: &str, quantity: i64) -> (i32, i64) {
    sell(pool, worker, date, "10:00", quantity).await;
    let (sale_id, _) = sale_of(pool, worker, date).await;
    let source_sale: String = sqlx::query_scalar("SELECT source_sale_id FROM imported_workday_sales WHERE sale_id = $1")
        .bind(sale_id)
        .fetch_one(pool)
        .await
        .unwrap();
    let fiado_id: i64 = sqlx::query_scalar(
        "INSERT INTO fiados (origin, device_id, source_credit_id, worker_id, worker_name, store_name, source_sale_id,
                             credit_date, due_date, total)
         VALUES ('movil', $1, $2, $3, 'Vendedor', 'Tienda', $4, $5::DATE, ($5::DATE + 10), $6) RETURNING id",
    )
    .bind(format!("movil-{worker}"))
    .bind(format!("c-{sale_id}"))
    .bind(worker)
    .bind(&source_sale)
    .bind(date)
    .bind(PRICE * quantity)
    .fetch_one(pool)
    .await
    .unwrap();
    (sale_id, fiado_id)
}

fn void_dto(status: SaleStatus) -> VoidSaleDto {
    VoidSaleDto { target_status: status, reason: "error".into(), performed_by: None }
}

fn today() -> NaiveDate {
    day("2026-12-24")
}

async fn owed(pool: &PgPool) -> (i64, i64) {
    let totals = fiados::totals(pool, today()).await.unwrap().balance;
    let report = aging(pool, None, false, 0).await.unwrap().total_debt;
    (totals, report)
}

#[sqlx::test(migrations = "./migrations")]
async fn voiding_a_credit_sale_without_payments_voids_its_fiado_and_balances_stay_equal(pool: PgPool) {
    seed(&pool).await;
    let (keep_sale, _) = credit_sale(&pool, "w1", "2026-12-10", 3).await;
    let (void_sale, void_fiado) = credit_sale(&pool, "w2", "2026-12-11", 2).await;
    assert_eq!(owed(&pool).await, (PRICE * 5, PRICE * 5));

    sales_service::void_sale(&pool, void_sale, void_dto(SaleStatus::Cancelled)).await.unwrap();

    assert_eq!(owed(&pool).await, (PRICE * 3, PRICE * 3), "solo queda lo de la venta que sigue viva");
    let (status, reason, by): (String, Option<String>, Option<String>) =
        sqlx::query_as("SELECT status, void_reason, voided_by FROM fiados WHERE id = $1")
            .bind(void_fiado)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(status, "voided");
    assert!(reason.unwrap().contains(&void_sale.to_string()));
    assert!(by.is_some());
    let audited: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM audit_events WHERE action = 'fiado.void' AND entity_id = $1",
    )
    .bind(void_fiado.to_string())
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(audited, 1);
    let keep: String = sqlx::query_scalar("SELECT status::TEXT FROM sales WHERE id = $1").bind(keep_sale).fetch_one(&pool).await.unwrap();
    assert_eq!(keep, "completed");
}

#[sqlx::test(migrations = "./migrations")]
async fn refunding_through_the_other_target_status_voids_the_fiado_too(pool: PgPool) {
    seed(&pool).await;
    let (sale, fiado) = credit_sale(&pool, "w1", "2026-12-10", 2).await;
    sales_service::void_sale(&pool, sale, void_dto(SaleStatus::Refunded)).await.unwrap();
    let status: String = sqlx::query_scalar("SELECT status FROM fiados WHERE id = $1").bind(fiado).fetch_one(&pool).await.unwrap();
    assert_eq!(status, "voided");
    assert_eq!(owed(&pool).await, (0, 0));
}

#[sqlx::test(migrations = "./migrations")]
async fn a_fiado_with_payments_blocks_the_void_and_nothing_changes(pool: PgPool) {
    seed(&pool).await;
    let (sale, fiado) = credit_sale(&pool, "w1", "2026-12-10", 2).await;
    fiados::register_payment(
        &pool,
        fiado,
        fiados::PaymentDto { amount: 100_000, method: None, note: None, performed_by: Some("andres".into()), idempotency_key: None },
    )
    .await
    .unwrap();
    let stock_before: i32 = sqlx::query_scalar("SELECT stock FROM product_variants WHERE barcode = $1").bind(BARCODE).fetch_one(&pool).await.unwrap();
    let error = sales_service::void_sale(&pool, sale, void_dto(SaleStatus::Cancelled)).await.unwrap_err().to_string();
    assert!(error.contains("Esta venta tiene abonos registrados: anúlalos primero en Fiados"), "{error}");
    let sale_status: String = sqlx::query_scalar("SELECT status::TEXT FROM sales WHERE id = $1").bind(sale).fetch_one(&pool).await.unwrap();
    assert_eq!(sale_status, "completed");
    let stock_after: i32 = sqlx::query_scalar("SELECT stock FROM product_variants WHERE barcode = $1").bind(BARCODE).fetch_one(&pool).await.unwrap();
    assert_eq!(stock_before, stock_after, "el stock no se repuso");
    assert_eq!(owed(&pool).await, (PRICE * 2 - 100_000, PRICE * 2 - 100_000));

    // Anulado el abono, la venta ya se puede anular y el fiado se anula con ella.
    let payment_id: i64 = sqlx::query_scalar("SELECT id FROM fiado_payments WHERE fiado_id = $1").bind(fiado).fetch_one(&pool).await.unwrap();
    fiados::void_payment(&pool, payment_id, fiados::VoidDto { reason: "error".into(), performed_by: Some("andres".into()) })
        .await
        .unwrap();
    sales_service::void_sale(&pool, sale, void_dto(SaleStatus::Cancelled)).await.unwrap();
    assert_eq!(owed(&pool).await, (0, 0));
}

#[sqlx::test(migrations = "./migrations")]
async fn a_normal_paid_sale_is_voided_exactly_as_before(pool: PgPool) {
    seed(&pool).await;
    sell(&pool, "w1", "2026-12-10", "10:00", 2).await;
    let (sale, _) = sale_of(&pool, "w1", "2026-12-10").await;
    sales_service::void_sale(&pool, sale, void_dto(SaleStatus::Cancelled)).await.unwrap();
    let status: String = sqlx::query_scalar("SELECT status::TEXT FROM sales WHERE id = $1").bind(sale).fetch_one(&pool).await.unwrap();
    assert_eq!(status, "cancelled");
    let fiado_events: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM audit_events WHERE action = 'fiado.void'").fetch_one(&pool).await.unwrap();
    assert_eq!(fiado_events, 0);
    assert_eq!(owed(&pool).await, (0, 0));
}
