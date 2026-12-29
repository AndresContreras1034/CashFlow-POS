//! REVISIÓN DE DINERO (2026-12-24): reproducciones de los hallazgos de docs/diseno/REVISION-DINERO-2026-12-24.md.
//! Las `#[ignore]` no entran a la suite: cada una afirma el comportamiento ESPERADO y por eso FALLA
//! hoy si el defecto es real. Correr: node scripts/probar-bd.mjs --test revision_dinero_repro -- --ignored --nocapture
#![allow(dead_code)]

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


// ─────────────── H2 (corregido, migración 100): devolución anulada DESPUÉS de liquidar ───────────────

/// La devolución resta de la comisión del período en que se REGISTRA. Si se liquida ese período y después
/// se anula la devolución (error de captura), un ajuste pendiente repone lo descontado: lo pagado entre los dos
/// períodos suma la comisión sobre lo realmente vendido neto.
#[sqlx::test(migrations = "./migrations")]
async fn h2_voiding_a_settled_return_gives_the_commission_back(pool: PgPool) {
    seed(&pool).await;
    sell(&pool, "w1", "2026-11-10", "10:00", 10).await; // 4.200.000
    profile(&pool, "w1", 0, "monthly", true, Some(1_000)).await; // 10 %
    let (sale_id, item_id) = sale_of(&pool, "w1", "2026-11-10").await;
    let return_id = give_back(&pool, sale_id, item_id, 5, "2026-11-20").await; // registrada en noviembre
    let closed = service::close_period(&pool, PeriodKind::Monthly, day("2026-11-15"), vec!["w1".into()], vec![])
        .await
        .unwrap();
    assert_eq!(closed.created[0].commission_amount, 210_000, "10 % de (4.200.000 − 2.100.000)");

    returns_service::void_return(&pool, return_id, VoidReturnDto { reason: "Error de captura".into(), performed_by: None })
        .await
        .unwrap();

    // El ajuste se registra HOY; se fija en diciembre para que la prueba no dependa del calendario.
    sqlx::query("UPDATE payroll_return_adjustments SET applied_on = '2026-12-05'").execute(&pool).await.unwrap();
    // La devolución nunca existió: la comisión justa es 10 % de 4.200.000 = 420.000.
    let december = line(&pool, PeriodKind::Monthly, "2026-12-15", "w1").await;
    let paid_or_owed = closed.created[0].commission_amount + december.commission_amount;
    assert_eq!(paid_or_owed, 420_000, "se descontaron 210.000 por una devolución anulada y no se repusieron");
}

async fn void(pool: &PgPool, id: i64) {
    returns_service::void_return(pool, id, VoidReturnDto { reason: "Error de captura".into(), performed_by: None }).await.unwrap();
}

async fn close(pool: &PgPool, on: &str) -> service::CloseResult {
    service::close_period(pool, PeriodKind::Monthly, day(on), vec!["w1".into()], vec![]).await.unwrap()
}

async fn adjustments(pool: &PgPool) -> Vec<(i64, i64, Option<i64>)> {
    sqlx::query_as("SELECT return_id, delta, settlement_id FROM payroll_return_adjustments ORDER BY id").fetch_all(pool).await.unwrap()
}

/// El período siguiente lo paga UNA vez, la liquidación vieja no cambia y el siguiente a ese queda limpio.
#[sqlx::test(migrations = "./migrations")]
async fn h2_the_adjustment_is_paid_once_and_the_closed_settlement_stays(pool: PgPool) {
    seed(&pool).await;
    sell(&pool, "w1", "2026-08-10", "10:00", 10).await;
    profile(&pool, "w1", 0, "monthly", true, Some(1_000)).await;
    let (sale_id, item_id) = sale_of(&pool, "w1", "2026-08-10").await;
    let id = give_back(&pool, sale_id, item_id, 5, "2026-08-20").await;
    let august = close(&pool, "2026-08-15").await.created.remove(0);
    void(&pool, id).await;
    sqlx::query("UPDATE payroll_return_adjustments SET applied_on = '2026-09-05'").execute(&pool).await.unwrap();

    let september = close(&pool, "2026-09-15").await.created.remove(0);
    assert_eq!((september.edit_adjustments_total, september.commission_amount), (5 * PRICE, 210_000));
    assert_eq!(september.edit_adjustments[0]["kind"], "return_void");
    assert_eq!(september.edit_adjustments[0]["return_id"], id);
    assert_eq!(adjustments(&pool).await, vec![(id, 5 * PRICE, Some(september.id))]);
    let october = line(&pool, PeriodKind::Monthly, "2026-10-15", "w1").await;
    assert_eq!((october.edit_adjustments_total, october.commission_amount), (0, 0), "no se paga dos veces");
    let shown = line(&pool, PeriodKind::Monthly, "2026-08-15", "w1").await;
    assert_eq!((shown.returns_total, shown.commission_amount), (august.returns_total, august.commission_amount));
    assert!(sqlx::query("DELETE FROM payroll_return_adjustments").execute(&pool).await.is_err());
}

/// Período abierto: la devolución anulada simplemente deja de restar; un ajuste además la pagaría dos veces.
#[sqlx::test(migrations = "./migrations")]
async fn h2_an_open_period_or_a_worker_without_commission_gets_no_adjustment(pool: PgPool) {
    seed(&pool).await;
    sell(&pool, "w1", "2026-11-10", "10:00", 10).await;
    profile(&pool, "w1", 0, "monthly", true, Some(1_000)).await;
    let (sale_id, item_id) = sale_of(&pool, "w1", "2026-11-10").await;
    let id = give_back(&pool, sale_id, item_id, 5, "2026-11-20").await;
    void(&pool, id).await;
    assert!(adjustments(&pool).await.is_empty());
    assert_eq!(close(&pool, "2026-11-15").await.created[0].commission_amount, 420_000);
    // Registrada cuando noviembre ya estaba cerrado: esa liquidación nunca la descontó.
    let late = give_back_now(&pool, sale_id, item_id, 1, "2026-11-25").await;
    void(&pool, late).await;
    assert!(adjustments(&pool).await.is_empty());

    sell(&pool, "w2", "2026-11-11", "10:00", 10).await;
    profile(&pool, "w2", 1_000_000, "monthly", false, None).await;
    let (sale_id, item_id) = sale_of(&pool, "w2", "2026-11-11").await;
    let id = give_back(&pool, sale_id, item_id, 5, "2026-11-20").await;
    service::close_period(&pool, PeriodKind::Monthly, day("2026-11-15"), vec!["w2".into()], vec![]).await.unwrap();
    void(&pool, id).await;
    assert!(adjustments(&pool).await.is_empty(), "sin comisión no se le había descontado nada");
}

/// En octubre vendió 2 y le devolvieron 7 de una venta de septiembre: la base quedó en 0, no en −5. Anular las
/// dos devoluciones repone 2 (lo que perdió), no 7.
#[sqlx::test(migrations = "./migrations")]
async fn h2_with_the_base_at_zero_only_what_was_really_lost_comes_back(pool: PgPool) {
    seed(&pool).await;
    sell(&pool, "w1", "2026-09-10", "10:00", 10).await;
    sell(&pool, "w1", "2026-10-10", "10:00", 2).await;
    profile(&pool, "w1", 0, "monthly", true, Some(1_000)).await;
    let (sale_id, item_id) = sale_of(&pool, "w1", "2026-09-10").await;
    let a = give_back(&pool, sale_id, item_id, 4, "2026-10-20").await;
    let b = give_back(&pool, sale_id, item_id, 3, "2026-10-21").await;
    assert_eq!(close(&pool, "2026-10-15").await.created[0].commission_base, 0);
    // A la vez: la segunda tiene que ver lo que repuso la primera.
    tokio::join!(void(&pool, a), void(&pool, b));
    let restored: i64 = adjustments(&pool).await.iter().map(|(_, delta, _)| delta).sum();
    assert_eq!(restored, 2 * PRICE);
}

// ─────────────── H3: la fecha de una devolución cuenta distinto en la pantalla y en reportes/nómina ───────────────

/// Pantalla «Devoluciones» filtra por `return_date` (la que escribe quien registra); reportes y nómina cuentan
/// el día en que se REGISTRÓ (`created_at`). Una devolución de noviembre registrada hoy aparece en noviembre en la
/// pantalla y en diciembre en el reporte: el mismo dinero en dos meses distintos según dónde se mire.
#[sqlx::test(migrations = "./migrations")]
#[ignore = "H3: inconsistencia — pantalla (return_date) vs reportes/nómina (created_at)"]
async fn h3_a_late_registered_return_lands_in_different_months_depending_on_the_view(pool: PgPool) {
    use pos_lib::modules::reports::returns_report::returns_report;
    use pos_lib::modules::returns::dto::ReturnFilterDto;
    seed(&pool).await;
    sell(&pool, "w1", "2026-11-10", "10:00", 4).await;
    let (sale_id, item_id) = sale_of(&pool, "w1", "2026-11-10").await;
    give_back_now(&pool, sale_id, item_id, 1, "2026-11-12").await; // registrada hoy, fechada el 12 de nov
    let screen = returns_service::list_returns(
        &pool,
        ReturnFilterDto {
            date_from: Some(day("2026-11-01")),
            date_to: Some(day("2026-11-30")),
            route_id: None,
            deliverer_id: None,
            reason_code: None,
            sale_id: None,
            status: None,
            page: None,
            page_size: None,
        },
    )
    .await
    .unwrap();
    let report = returns_report(&pool, day("2026-11-01"), day("2026-11-30"), None).await.unwrap();
    assert_eq!(
        screen.totals.value, report.total_value,
        "pantalla de noviembre = {} pero reporte de noviembre = {}",
        screen.totals.value, report.total_value
    );
}
