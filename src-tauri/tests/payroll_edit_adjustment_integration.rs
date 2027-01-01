//! Nómina P4b: ajuste por edición de ventas de períodos ya liquidados.
//!
//! Reglas que fijan estas pruebas (dinero):
//! * la liquidación cerrada NUNCA se reescribe;
//! * la diferencia (positiva o negativa) de una edición aplicada sobre una venta de un período ya
//!   liquidado queda como «ajuste por edición» pendiente del mismo vendedor y entra a la base de
//!   comisión del siguiente período que se cierre, una sola vez;
//! * una edición posterior de la misma venta REEMPLAZA el ajuste pendiente (no lo suma dos veces);
//! * edición rechazada o en revisión no ajusta; una venta anulada después no cuenta;
//! * la comisión se redondea UNA vez sobre la base ya ajustada.
//!
//! Las fechas son de períodos pasados (septiembre/octubre/noviembre de 2026) para poder cerrarlos;
//! el día en que se registra el ajuste (hoy) se retrocede con SQL para «viajar» al período siguiente.

use chrono::NaiveDate;
use pos_lib::modules::payroll::calc::{self, PeriodKind};
use pos_lib::modules::payroll::edit_adjustments;
use pos_lib::modules::payroll::service::{self, PayrollLine, SavePayrollProfileDto};
use pos_lib::modules::sales::dto::VoidSaleDto;
use pos_lib::modules::sales::models::SaleStatus;
use pos_lib::modules::sales::sale_edits::service as edits;
use pos_lib::modules::sales::service::void_sale;
use pos_lib::modules::sales::workday_import::import_workday_sales;
use serde_json::{json, Value};
use sqlx::PgPool;

const BARCODE: &str = "7700000000043";
/// Precio «feo» a propósito: los redondeos no salen exactos por casualidad.
const PRICE: i64 = 100_333;
const QTY: i64 = 10;
const TOTAL: i64 = PRICE * QTY;
const SEP_SALE: &str = "2026-09-12T09:41:07-05:00";
const OCT_SALE: &str = "2026-10-12T09:41:07-05:00";

fn day(text: &str) -> NaiveDate {
    text.parse().unwrap()
}

async fn seed(pool: &PgPool) {
    let category: i32 = sqlx::query_scalar("INSERT INTO categories (name) VALUES ('dulces') RETURNING id")
        .fetch_one(pool)
        .await
        .unwrap();
    let product: i32 =
        sqlx::query_scalar("INSERT INTO products (category_id, name) VALUES ($1, 'Gomitas 80 g') RETURNING id")
            .bind(category)
            .fetch_one(pool)
            .await
            .unwrap();
    sqlx::query(
        "INSERT INTO product_variants (product_id, attributes, barcode, price, stock, allow_negative)
         VALUES ($1, '{}'::jsonb, $2, $3, 100000, TRUE)",
    )
    .bind(product)
    .bind(BARCODE)
    .bind(PRICE)
    .execute(pool)
    .await
    .unwrap();
}

fn device(worker: &str) -> String {
    format!("movil-{worker}")
}

fn sale_json(source_id: &str, local_id: i64, created_at: &str, qty: i64, payments: Value) -> Value {
    let total = PRICE * qty;
    json!({
        "id": source_id, "local_id": local_id, "invoice": format!("F-{local_id}"), "visit_id": null,
        "customer_key": null, "created_at": created_at, "observations": null, "status": "completed",
        "subtotal": total, "discount": 0, "tax": 0, "total": total,
        "items": [{ "barcode": BARCODE, "name": "Gomitas 80 g", "quantity": qty,
                    "unit_price": PRICE, "discount": 0, "tax": 0, "subtotal": total }],
        "payments": payments
    })
}

fn paid_sale(source_id: &str, local_id: i64, created_at: &str, qty: i64) -> Value {
    sale_json(source_id, local_id, created_at, qty, json!([{ "method": "cash", "amount": PRICE * qty }]))
}

fn workday(worker: &str, export_id: &str, sales: Vec<Value>, extra: Value) -> Value {
    let mut file = json!({
        "schema_version": 1, "export_id": export_id, "exported_at": "2026-12-23T18:00:00-05:00",
        "source": { "application": "CashFlow-POS", "device_id": device(worker) },
        "worker": { "id": worker, "name": format!("Vendedor {worker}") }, "route": null,
        "shift": { "id": format!("shift-{export_id}"), "opened_at": "2026-12-23T09:00:00-05:00",
                   "closed_at": "2026-12-23T17:00:00-05:00", "timezone": "America/Bogota",
                   "start_location": null, "end_location": null, "breaks": [] },
        "cash": null, "customers_registered": [], "visits": [], "sales": sales
    });
    for (key, value) in extra.as_object().cloned().unwrap_or_default() {
        file[key] = value;
    }
    file
}

/// Edición de la venta local `local`, creada en `created_at` con `orig_qty` unidades en el PC al
/// llegar, que la deja con `qty` unidades (todo pagado).
fn edit(id: &str, local: i64, revision: i64, created_at: &str, orig_qty: i64, qty: i64) -> Value {
    let total = PRICE * qty;
    json!({
        "id": id, "localId": local, "baseRevision": revision - 1, "revision": revision,
        "editedAt": "2026-12-23T08:15:00-05:00", "reason": "error", "note": "Corrección",
        "saleCreatedAt": created_at, "saleTotal": PRICE * orig_qty,
        "previous": { "total": PRICE * orig_qty, "discount": 0, "notes": null, "paid": PRICE * orig_qty, "credit": 0, "items": [] },
        "sale": {
            "observations": null, "subtotal": total, "discount": 0, "tax": 0, "total": total,
            "items": [{ "barcode": BARCODE, "name": "Gomitas 80 g", "quantity": qty,
                        "unit_price": PRICE, "discount": 0, "tax": 0, "subtotal": total }],
            "payments": [{ "method": "cash", "amount": total, "declared": false }]
        },
        "credit": null
    })
}

async fn send_edits(pool: &PgPool, worker: &str, export_id: &str, list: Vec<Value>) {
    import_workday_sales(pool, workday(worker, export_id, vec![], json!({ "saleEdits": list })))
        .await
        .unwrap();
}

async fn profile(pool: &PgPool, worker: &str, commission: bool, bps: Option<i32>) {
    sqlx::query("INSERT INTO field_workers (id, name) VALUES ($1, $1) ON CONFLICT DO NOTHING")
        .bind(worker)
        .execute(pool)
        .await
        .unwrap();
    service::save_profile(
        pool,
        SavePayrollProfileDto {
            worker_id: worker.into(),
            base_salary: 0,
            salary_period: "monthly".into(),
            receives_commission: commission,
            commission_bps: bps,
        },
    )
    .await
    .unwrap();
}

async fn line(pool: &PgPool, on: &str, worker: &str) -> PayrollLine {
    service::preview(pool, PeriodKind::Monthly, day(on))
        .await
        .unwrap()
        .lines
        .into_iter()
        .find(|l| l.worker_id == worker)
        .unwrap_or_else(|| panic!("{worker} no aparece"))
}

async fn close(pool: &PgPool, on: &str, worker: &str) -> service::CloseResult {
    service::close_period(pool, PeriodKind::Monthly, day(on), vec![worker.into()], vec![])
        .await
        .unwrap()
}

async fn sale_pk(pool: &PgPool, worker: &str, local_id: i64) -> i32 {
    sqlx::query_scalar("SELECT sale_id FROM imported_workday_sales WHERE device_id = $1 AND source_local_id = $2")
        .bind(device(worker))
        .bind(local_id)
        .fetch_one(pool)
        .await
        .unwrap()
}

async fn sale_total(pool: &PgPool, sale_id: i32) -> i64 {
    sqlx::query_scalar("SELECT total FROM sales WHERE id = $1").bind(sale_id).fetch_one(pool).await.unwrap()
}

async fn edit_row(pool: &PgPool, edit_id: &str) -> (i64, String, bool) {
    sqlx::query_as("SELECT id, status, period_closed FROM mobile_sale_edits WHERE edit_id = $1")
        .bind(edit_id)
        .fetch_one(pool)
        .await
        .unwrap_or_else(|error| panic!("la edición {edit_id} no quedó registrada: {error}"))
}

async fn decide(pool: &PgPool, edit_id: &str, decision: &str) -> Result<edits::SaleEdit, String> {
    let (id, _, _) = edit_row(pool, edit_id).await;
    edits::decide(
        pool,
        id,
        edits::DecideDto {
            decision: decision.into(),
            note: (decision == "reject").then(|| "No la acordamos".to_string()),
            performed_by: Some("andres".into()),
        },
    )
    .await
    .map_err(|error| error.to_string())
}

/// `(venta, delta, edición, revisión, liquidación)` de todos los ajustes.
async fn adjustments(pool: &PgPool) -> Vec<(i32, i64, String, i32, Option<i64>)> {
    sqlx::query_as(
        "SELECT sale_id, delta, edit_id, revision, settlement_id FROM payroll_edit_adjustments ORDER BY id",
    )
    .fetch_all(pool)
    .await
    .unwrap()
}

/// Simula que el ajuste se registró ese día (el período al que «viaja»).
async fn move_pending_to(pool: &PgPool, date: &str) {
    sqlx::query("UPDATE payroll_edit_adjustments SET applied_on = $1::DATE WHERE settlement_id IS NULL")
        .bind(date)
        .execute(pool)
        .await
        .unwrap();
}

/// Septiembre: w1 vende 10 unidades (local 118) y se liquida. Devuelve el id de la venta.
async fn september_closed(pool: &PgPool) -> i32 {
    seed(pool).await;
    import_workday_sales(
        pool,
        workday("w1", "exp-sep", vec![paid_sale("sale-sep-118", 118, SEP_SALE, QTY)], json!({})),
    )
    .await
    .unwrap();
    profile(pool, "w1", true, None).await;
    let closed = close(pool, "2026-09-15", "w1").await;
    assert_eq!(closed.created.len(), 1);
    assert_eq!(closed.created[0].sales_total, TOTAL);
    assert_eq!(closed.created[0].edit_adjustments_total, 0);
    sale_pk(pool, "w1", 118).await
}

// ------------------------------------------------------------------------------------------
// Período abierto: sin ajuste
// ------------------------------------------------------------------------------------------

#[sqlx::test(migrations = "./migrations")]
async fn edit_in_an_open_period_changes_the_sale_total_and_creates_no_adjustment(pool: PgPool) {
    seed(&pool).await;
    import_workday_sales(
        &pool,
        workday("w1", "exp-oct", vec![paid_sale("sale-oct-118", 118, OCT_SALE, QTY)], json!({})),
    )
    .await
    .unwrap();
    profile(&pool, "w1", true, None).await;
    send_edits(&pool, "w1", "exp-2", vec![edit("e1", 118, 1, OCT_SALE, QTY, 4)]).await;

    let (_, status, period_closed) = edit_row(&pool, "e1").await;
    assert_eq!((status.as_str(), period_closed), ("applied", false));
    assert!(adjustments(&pool).await.is_empty(), "período abierto: nada que ajustar");
    // El período abierto se recalcula solo con el total nuevo.
    let l = line(&pool, "2026-10-15", "w1").await;
    assert_eq!((l.sales_total, l.edit_adjustments_total), (PRICE * 4, 0));
    assert!(l.edit_adjustments.is_empty());
    assert!(!l.formula.contains("ajustes"), "{}", l.formula);
    assert_eq!(l.commission_amount, calc::commission_amount(PRICE * 4, 150, 0));
}

// ------------------------------------------------------------------------------------------
// Período cerrado: va al siguiente abierto
// ------------------------------------------------------------------------------------------

#[sqlx::test(migrations = "./migrations")]
async fn closed_period_edit_goes_to_the_next_open_period_and_never_rewrites_the_settlement(pool: PgPool) {
    let sale_id = september_closed(&pool).await;
    // Algo vendido en octubre por el mismo vendedor.
    import_workday_sales(
        &pool,
        workday("w1", "exp-oct", vec![paid_sale("sale-oct-200", 200, OCT_SALE, 3)], json!({})),
    )
    .await
    .unwrap();
    let before: Vec<service::Settlement> = service::list_settlements(&pool, 10).await.unwrap();

    // Llega la edición (10 → 4): período liquidado → en revisión, SIN ajuste todavía.
    send_edits(&pool, "w1", "exp-2", vec![edit("e1", 118, 1, SEP_SALE, QTY, 4)]).await;
    assert_eq!(edit_row(&pool, "e1").await.1, "en_revision");
    assert!(adjustments(&pool).await.is_empty());
    assert_eq!(sale_total(&pool, sale_id).await, TOTAL, "la venta no se toca hasta decidir");

    // El administrador aplica: queda el ajuste de −6 unidades.
    let applied = decide(&pool, "e1", "apply").await.unwrap();
    assert_eq!((applied.status.as_str(), applied.period_closed), ("applied", true));
    assert_eq!(sale_total(&pool, sale_id).await, PRICE * 4);
    let rows = adjustments(&pool).await;
    assert_eq!(rows, vec![(sale_id, -6 * PRICE, "e1".into(), 1, None)]);
    let audit: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM audit_events WHERE action = 'payroll.edit_adjustment'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(audit, 1, "el ajuste queda auditado");

    // La liquidación de septiembre es exactamente la de antes (ni sus cifras ni su fórmula).
    let after = service::list_settlements(&pool, 10).await.unwrap();
    assert_eq!(after.len(), 1);
    assert_eq!(
        (after[0].sales_total, after[0].commission_base, after[0].commission_amount, after[0].total_pay, after[0].formula.clone()),
        (before[0].sales_total, before[0].commission_base, before[0].commission_amount, before[0].total_pay, before[0].formula.clone())
    );
    let sep = line(&pool, "2026-09-15", "w1").await;
    assert_eq!((sep.sales_total, sep.commission_amount, sep.edit_adjustments_total), (TOTAL, before[0].commission_amount, 0));

    // El ajuste «viaja» al período de octubre (el siguiente que se cierra).
    move_pending_to(&pool, "2026-10-20").await;
    let oct = line(&pool, "2026-10-15", "w1").await;
    assert_eq!(oct.sales_total, 3 * PRICE);
    assert_eq!(oct.edit_adjustments_total, -6 * PRICE);
    assert_eq!(oct.edit_adjustments.len(), 1);
    let item = &oct.edit_adjustments[0];
    assert_eq!((item.sale_id, item.delta, item.edit_id.as_str(), item.revision, item.counted), (sale_id, -6 * PRICE, "e1", 1, true));
    assert_eq!(item.invoice.as_deref(), Some("F-118"), "referencia a la venta");
    // Base = 3 unidades − 6 unidades → negativa → 0 (la comisión nunca es negativa).
    assert_eq!(oct.commission_base, 0);
    assert!(oct.formula.contains("− ajustes de períodos ya liquidados"), "{}", oct.formula);
    // Septiembre (cerrada) no muestra ajustes: nada se le añade.
    assert_eq!(line(&pool, "2026-09-15", "w1").await.edit_adjustments_total, 0);
}

#[sqlx::test(migrations = "./migrations")]
async fn closing_the_next_period_includes_the_adjustment_once_and_never_duplicates_it(pool: PgPool) {
    let sale_id = september_closed(&pool).await;
    // Octubre: 20 unidades vendidas → base suficiente para absorber el ajuste negativo.
    import_workday_sales(
        &pool,
        workday("w1", "exp-oct", vec![paid_sale("sale-oct-200", 200, OCT_SALE, 20)], json!({})),
    )
    .await
    .unwrap();
    send_edits(&pool, "w1", "exp-2", vec![edit("e1", 118, 1, SEP_SALE, QTY, 4)]).await;
    decide(&pool, "e1", "apply").await.unwrap();
    move_pending_to(&pool, "2026-10-20").await;

    let preview = line(&pool, "2026-10-15", "w1").await;
    let expected_base = 20 * PRICE - 6 * PRICE;
    assert_eq!((preview.commission_base, preview.edit_adjustments_total), (expected_base, -6 * PRICE));
    assert_eq!(preview.commission_amount, calc::commission_amount(expected_base, 150, 0));

    // Cerrar octubre: la liquidación guarda el ajuste (foto) y la fila queda atada a ella.
    let closed = close(&pool, "2026-10-15", "w1").await;
    assert_eq!(closed.created.len(), 1);
    let oct = &closed.created[0];
    assert_eq!(oct.edit_adjustments_total, -6 * PRICE);
    assert_eq!(oct.commission_base, expected_base);
    assert_eq!(oct.commission_amount, preview.commission_amount);
    assert_eq!(oct.total_pay, preview.total_pay);
    assert!(oct.formula.contains("ajustes de períodos ya liquidados"), "{}", oct.formula);
    let detail = oct.edit_adjustments.as_array().unwrap();
    assert_eq!(detail.len(), 1);
    assert_eq!((detail[0]["sale_id"].as_i64(), detail[0]["delta"].as_i64(), detail[0]["edit_id"].as_str()),
        (Some(i64::from(sale_id)), Some(-6 * PRICE), Some("e1")));
    let rows = adjustments(&pool).await;
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].4, Some(oct.id), "el ajuste queda atado a la liquidación de octubre");

    // Repetir el cierre no duplica nada.
    let again = close(&pool, "2026-10-15", "w1").await;
    assert_eq!((again.created.len(), again.already_closed.len()), (0, 1));
    assert_eq!(adjustments(&pool).await.len(), 1);
    let listed = service::list_settlements(&pool, 10).await.unwrap();
    assert_eq!(listed.len(), 2);

    // Octubre ya cerrada se sigue mostrando con su foto y sus ajustes.
    let shown = line(&pool, "2026-10-15", "w1").await;
    assert_eq!((shown.edit_adjustments_total, shown.commission_base), (-6 * PRICE, expected_base));
    assert_eq!(shown.edit_adjustments.len(), 1);
    assert!(shown.settlement.is_some());

    // Noviembre (siguiente) NO vuelve a descontarlo.
    let nov = line(&pool, "2026-11-15", "w1").await;
    assert_eq!((nov.edit_adjustments_total, nov.edit_adjustments.len()), (0, 0));
    let nov_closed = close(&pool, "2026-11-15", "w1").await;
    assert_eq!(nov_closed.created[0].edit_adjustments_total, 0);
    assert_eq!(nov_closed.created[0].edit_adjustments, json!([]));

    // Septiembre y octubre intactas: una ya cerrada no cambia ni a mano.
    let tamper = sqlx::query("UPDATE payroll_settlements SET edit_adjustments_total = 0 WHERE id = $1")
        .bind(oct.id)
        .execute(&pool)
        .await;
    assert!(tamper.is_err(), "la foto del ajuste es inmutable");
    let delete = sqlx::query("DELETE FROM payroll_edit_adjustments").execute(&pool).await;
    assert!(delete.is_err(), "un ajuste no se borra");
    let rewrite = sqlx::query("UPDATE payroll_edit_adjustments SET delta = 0").execute(&pool).await;
    assert!(rewrite.is_err(), "un ajuste liquidado no se modifica");
}

// ------------------------------------------------------------------------------------------
// Dos ediciones de la misma venta: el ajuste refleja la última revisión
// ------------------------------------------------------------------------------------------

#[sqlx::test(migrations = "./migrations")]
async fn a_newer_revision_replaces_the_pending_adjustment_instead_of_adding_a_second_one(pool: PgPool) {
    let sale_id = september_closed(&pool).await;

    // Rev. 1: 10 → 4 (−6 unidades). Se aplica.
    send_edits(&pool, "w1", "exp-2", vec![edit("e1", 118, 1, SEP_SALE, QTY, 4)]).await;
    decide(&pool, "e1", "apply").await.unwrap();
    assert_eq!(adjustments(&pool).await, vec![(sale_id, -6 * PRICE, "e1".into(), 1, None)]);

    // Rev. 2: 4 → 7. También en revisión; al aplicarla REEMPLAZA el ajuste: total de hoy (7) − liquidado (10).
    send_edits(&pool, "w1", "exp-3", vec![edit("e2", 118, 2, SEP_SALE, QTY, 7)]).await;
    assert_eq!(edit_row(&pool, "e2").await.1, "en_revision");
    assert_eq!(adjustments(&pool).await.len(), 1, "en revisión no toca el ajuste pendiente");
    decide(&pool, "e2", "apply").await.unwrap();
    let rows = adjustments(&pool).await;
    assert_eq!(rows, vec![(sale_id, -3 * PRICE, "e2".into(), 2, None)], "una fila, la última revisión");
    assert_eq!(sale_total(&pool, sale_id).await, 7 * PRICE);
    let history: Value = sqlx::query_scalar("SELECT history FROM payroll_edit_adjustments")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(history.as_array().unwrap().len(), 2, "queda el rastro de las dos ediciones");

    // Octubre: el ajuste es −3 unidades (no −6 −3 ni −6 +3 duplicado).
    move_pending_to(&pool, "2026-10-20").await;
    let oct = line(&pool, "2026-10-15", "w1").await;
    assert_eq!((oct.edit_adjustments_total, oct.edit_adjustments.len()), (-3 * PRICE, 1));
    assert_eq!(oct.edit_adjustments[0].edit_id, "e2");

    // Si el total de hoy vuelve exactamente al liquidado, el ajuste neto es 0 (sigue auditado).
    send_edits(&pool, "w1", "exp-4", vec![edit("e3", 118, 3, SEP_SALE, QTY, 10)]).await;
    decide(&pool, "e3", "apply").await.unwrap();
    assert_eq!(adjustments(&pool).await, vec![(sale_id, 0, "e3".into(), 3, None)]);
    assert_eq!(line(&pool, "2026-10-15", "w1").await.edit_adjustments_total, 0);
}

#[sqlx::test(migrations = "./migrations")]
async fn applying_only_the_latest_revision_supersedes_the_older_one_and_adjusts_once(pool: PgPool) {
    let sale_id = september_closed(&pool).await;
    send_edits(&pool, "w1", "exp-2", vec![edit("e1", 118, 1, SEP_SALE, QTY, 4)]).await;
    send_edits(&pool, "w1", "exp-3", vec![edit("e2", 118, 2, SEP_SALE, QTY, 7)]).await;
    assert_eq!((edit_row(&pool, "e1").await.1, edit_row(&pool, "e2").await.1), ("en_revision".into(), "en_revision".into()));
    decide(&pool, "e2", "apply").await.unwrap();
    assert_eq!(edit_row(&pool, "e1").await.1, "superseded");
    assert_eq!(adjustments(&pool).await, vec![(sale_id, -3 * PRICE, "e2".into(), 2, None)]);
    // La vieja ya no se puede aplicar (no suma un segundo ajuste).
    assert!(decide(&pool, "e1", "apply").await.is_err());
    assert_eq!(adjustments(&pool).await.len(), 1);
}

#[sqlx::test(migrations = "./migrations")]
async fn a_new_edit_after_the_adjustment_was_settled_adds_only_the_difference_to_a_new_row(pool: PgPool) {
    september_closed(&pool).await;
    import_workday_sales(
        &pool,
        workday("w1", "exp-oct", vec![paid_sale("sale-oct-200", 200, OCT_SALE, 20)], json!({})),
    )
    .await
    .unwrap();
    send_edits(&pool, "w1", "exp-2", vec![edit("e1", 118, 1, SEP_SALE, QTY, 4)]).await;
    decide(&pool, "e1", "apply").await.unwrap();
    move_pending_to(&pool, "2026-10-20").await;
    let oct = close(&pool, "2026-10-15", "w1").await.created.remove(0);
    assert_eq!(oct.edit_adjustments_total, -6 * PRICE);

    // La venta (que ya pagó −6 en octubre) se edita otra vez: 4 → 6 (+2). Solo ese +2 es nuevo.
    send_edits(&pool, "w1", "exp-3", vec![edit("e2", 118, 2, SEP_SALE, QTY, 6)]).await;
    decide(&pool, "e2", "apply").await.unwrap();
    let rows = adjustments(&pool).await;
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].4, Some(oct.id), "la fila de octubre no se toca");
    assert_eq!((rows[0].1, rows[1].1, rows[1].4), (-6 * PRICE, 2 * PRICE, None));
    move_pending_to(&pool, "2026-11-10").await;
    let nov = line(&pool, "2026-11-15", "w1").await;
    assert_eq!(nov.edit_adjustments_total, 2 * PRICE);
    // Octubre cerrada sigue igual.
    assert_eq!(line(&pool, "2026-10-15", "w1").await.edit_adjustments_total, -6 * PRICE);
}

// ------------------------------------------------------------------------------------------
// Edición rechazada / no aplicada
// ------------------------------------------------------------------------------------------

#[sqlx::test(migrations = "./migrations")]
async fn a_rejected_edit_creates_no_adjustment_and_leaves_everything_as_it_was(pool: PgPool) {
    let sale_id = september_closed(&pool).await;
    let settlements_before = service::list_settlements(&pool, 10).await.unwrap();
    send_edits(&pool, "w1", "exp-2", vec![edit("e1", 118, 1, SEP_SALE, QTY, 4)]).await;
    let rejected = decide(&pool, "e1", "reject").await.unwrap();
    assert_eq!(rejected.status, "rejected");
    assert!(adjustments(&pool).await.is_empty());
    assert_eq!(sale_total(&pool, sale_id).await, TOTAL);
    move_pending_to(&pool, "2026-10-20").await;
    assert_eq!(line(&pool, "2026-10-15", "w1").await.edit_adjustments_total, 0);

    // Rechazada al llegar (la venta del celular no coincide): tampoco ajusta.
    let mut mismatch = edit("e2", 118, 2, SEP_SALE, QTY, 4);
    mismatch["saleTotal"] = json!(TOTAL + 1);
    send_edits(&pool, "w1", "exp-3", vec![mismatch]).await;
    assert_eq!(edit_row(&pool, "e2").await.1, "rejected");
    // Huérfana (venta que no existe): tampoco.
    send_edits(&pool, "w1", "exp-4", vec![edit("e3", 999, 1, SEP_SALE, QTY, 4)]).await;
    assert_eq!(edit_row(&pool, "e3").await.1, "orphan");
    assert!(adjustments(&pool).await.is_empty());

    let settlements_after = service::list_settlements(&pool, 10).await.unwrap();
    assert_eq!(settlements_before.len(), settlements_after.len());
    assert_eq!(settlements_before[0].total_pay, settlements_after[0].total_pay);
}

// ------------------------------------------------------------------------------------------
// Venta anulada después
// ------------------------------------------------------------------------------------------

#[sqlx::test(migrations = "./migrations")]
async fn a_sale_voided_after_the_edit_does_not_count_and_stays_visible_as_not_counted(pool: PgPool) {
    let sale_id = september_closed(&pool).await;
    import_workday_sales(
        &pool,
        workday("w1", "exp-oct", vec![paid_sale("sale-oct-200", 200, OCT_SALE, 20)], json!({})),
    )
    .await
    .unwrap();
    send_edits(&pool, "w1", "exp-2", vec![edit("e1", 118, 1, SEP_SALE, QTY, 4)]).await;
    decide(&pool, "e1", "apply").await.unwrap();
    move_pending_to(&pool, "2026-10-20").await;
    assert_eq!(line(&pool, "2026-10-15", "w1").await.edit_adjustments_total, -6 * PRICE);

    // Se anula la venta editada.
    sqlx::query("UPDATE sales SET status = 'cancelled', voided_at = NOW(), voided_by = 'test', void_reason = 'prueba' WHERE id = $1")
        .bind(sale_id)
        .execute(&pool)
        .await
        .unwrap();
    let oct = line(&pool, "2026-10-15", "w1").await;
    assert_eq!(oct.edit_adjustments_total, 0, "una venta anulada no ajusta nada");
    assert_eq!(oct.edit_adjustments.len(), 1);
    assert!(!oct.edit_adjustments[0].counted, "se ve, marcada como que no cuenta");
    assert_eq!(oct.commission_base, 20 * PRICE);

    // Al cerrar octubre no se consume: sigue pendiente, la liquidación sale sin ajuste.
    let closed = close(&pool, "2026-10-15", "w1").await.created.remove(0);
    assert_eq!((closed.edit_adjustments_total, closed.commission_base), (0, 20 * PRICE));
    assert_eq!(closed.edit_adjustments, json!([]));
    let rows = adjustments(&pool).await;
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].4, None);

    // Un ajuste de una venta anulada no se puede registrar por segunda vía tampoco.
    let mut tx = pool.begin().await.unwrap();
    let (id, _, _) = edit_row_in(&mut tx, "e1").await;
    assert!(!edit_adjustments::register_applied_edit(&mut tx, id).await.unwrap(), "e1 ya está incluida");
    tx.rollback().await.unwrap();
}

async fn edit_row_in(tx: &mut sqlx::Transaction<'_, sqlx::Postgres>, edit_id: &str) -> (i64, String, bool) {
    sqlx::query_as("SELECT id, status, period_closed FROM mobile_sale_edits WHERE edit_id = $1")
        .bind(edit_id)
        .fetch_one(&mut **tx)
        .await
        .unwrap()
}

// ------------------------------------------------------------------------------------------
// Redondeos exactos
// ------------------------------------------------------------------------------------------

#[sqlx::test(migrations = "./migrations")]
async fn the_commission_is_rounded_once_over_the_adjusted_base(pool: PgPool) {
    september_closed(&pool).await;
    // Ajuste positivo +3 unidades (10 → 13) y 3 unidades vendidas en octubre, al 1,25 %.
    profile(&pool, "w1", true, Some(125)).await;
    import_workday_sales(
        &pool,
        workday("w1", "exp-oct", vec![paid_sale("sale-oct-200", 200, OCT_SALE, 3)], json!({})),
    )
    .await
    .unwrap();
    send_edits(&pool, "w1", "exp-2", vec![edit("e1", 118, 1, SEP_SALE, QTY, 13)]).await;
    decide(&pool, "e1", "apply").await.unwrap();
    assert_eq!(adjustments(&pool).await[0].1, 3 * PRICE);
    move_pending_to(&pool, "2026-10-20").await;

    let l = line(&pool, "2026-10-15", "w1").await;
    let base = 3 * PRICE + 3 * PRICE; // 601.998
    assert_eq!((l.commission_base, l.edit_adjustments_total), (base, 3 * PRICE));
    // 601.998 × 1,25 % = 7.524,975 centésimas = 75,24975 pesos → 75 pesos. Redondeando cada parte
    // por separado serían 38 + 38 = 76 pesos: no se hace.
    assert_eq!(l.commission_amount, 7_500);
    assert_eq!(l.commission_amount, calc::commission_amount(base, 125, 0));
    let separately = calc::commission_amount(3 * PRICE, 125, 0) + calc::commission_amount(3 * PRICE, 125, 0);
    assert_eq!(separately, 7_600);
    assert_ne!(l.commission_amount, separately);

    let closed = close(&pool, "2026-10-15", "w1").await.created.remove(0);
    assert_eq!((closed.commission_base, closed.commission_amount, closed.total_pay), (base, 7_500, 7_500));
}

// ------------------------------------------------------------------------------------------
// Sin comisión, otro vendedor, idempotencia
// ------------------------------------------------------------------------------------------

#[sqlx::test(migrations = "./migrations")]
async fn a_worker_without_commission_keeps_the_adjustment_pending_and_other_workers_are_untouched(pool: PgPool) {
    september_closed(&pool).await;
    // Otro vendedor con su propia venta de octubre y comisión.
    import_workday_sales(
        &pool,
        workday("w2", "exp-w2", vec![paid_sale("sale-w2-300", 300, OCT_SALE, 5)], json!({})),
    )
    .await
    .unwrap();
    profile(&pool, "w2", true, None).await;
    send_edits(&pool, "w1", "exp-2", vec![edit("e1", 118, 1, SEP_SALE, QTY, 4)]).await;
    decide(&pool, "e1", "apply").await.unwrap();
    move_pending_to(&pool, "2026-10-20").await;

    // El ajuste es de w1: w2 no lo ve.
    let w2 = line(&pool, "2026-10-15", "w2").await;
    assert_eq!((w2.edit_adjustments_total, w2.edit_adjustments.len(), w2.commission_base), (0, 0, 5 * PRICE));

    // w1 deja de recibir comisión: no se consume (sigue pendiente, visible, sin efecto).
    profile(&pool, "w1", false, None).await;
    import_workday_sales(
        &pool,
        workday("w1", "exp-oct", vec![paid_sale("sale-oct-200", 200, OCT_SALE, 20)], json!({})),
    )
    .await
    .unwrap();
    let l = line(&pool, "2026-10-15", "w1").await;
    assert_eq!((l.edit_adjustments_total, l.edit_adjustments.len(), l.commission_amount), (0, 1, 0));
    let closed = service::close_period(&pool, PeriodKind::Monthly, day("2026-10-15"), vec!["w1".into()], vec![])
        .await
        .unwrap();
    // Sin sueldo ni comisión: ni siquiera se liquida; el ajuste sigue pendiente para cuando la reciba.
    assert_eq!(closed.created.len(), 0);
    assert_eq!(adjustments(&pool).await[0].4, None);
}

#[sqlx::test(migrations = "./migrations")]
async fn reimporting_or_reapplying_the_same_edit_never_duplicates_the_adjustment(pool: PgPool) {
    let sale_id = september_closed(&pool).await;
    let file = workday("w1", "exp-2", vec![], json!({ "saleEdits": [edit("e1", 118, 1, SEP_SALE, QTY, 4)] }));
    import_workday_sales(&pool, file.clone()).await.unwrap();
    decide(&pool, "e1", "apply").await.unwrap();
    // Misma jornada otra vez, y la misma edición en otra jornada: nada nuevo.
    import_workday_sales(&pool, file).await.unwrap();
    send_edits(&pool, "w1", "exp-3", vec![edit("e1", 118, 1, SEP_SALE, QTY, 4)]).await;
    // Aplicarla de nuevo desde la API (ya decidida) falla y no cambia nada.
    assert!(decide(&pool, "e1", "apply").await.is_err());
    // Y el registro directo (por si un camino lo llamara dos veces) es idempotente.
    let mut tx = pool.begin().await.unwrap();
    let (id, _, _) = edit_row_in(&mut tx, "e1").await;
    assert!(!edit_adjustments::register_applied_edit(&mut tx, id).await.unwrap());
    tx.commit().await.unwrap();
    assert_eq!(adjustments(&pool).await, vec![(sale_id, -6 * PRICE, "e1".into(), 1, None)]);
}

// ------------------------------------------------------------------------------------------
// «Fiado pendiente» informativo
// ------------------------------------------------------------------------------------------

#[sqlx::test(migrations = "./migrations")]
async fn pending_credit_is_shown_for_information_and_does_not_change_the_commission(pool: PgPool) {
    seed(&pool).await;
    let source = "sale-oct-118";
    let total = PRICE * QTY;
    let credit = 500_000;
    let mut file = workday(
        "w1",
        "exp-oct",
        vec![sale_json(source, 118, OCT_SALE, QTY, json!([{ "method": "cash", "amount": total - credit }]))],
        json!({}),
    );
    file["creditSales"] = json!([{ "id": "c-1", "saleId": source, "storeName": "La Esquina", "date": "2026-10-12", "amount": credit }]);
    let report = import_workday_sales(&pool, file).await.unwrap();
    assert_eq!(report.credit.credits.stored, 1, "{:?}", report.credit);
    profile(&pool, "w1", true, None).await;

    let l = line(&pool, "2026-10-15", "w1").await;
    assert_eq!(l.credit_pending, credit);
    // La comisión sigue siendo sobre lo VENDIDO (incluye lo fiado).
    assert_eq!(l.commission_base, total);
    assert_eq!(l.commission_amount, calc::commission_amount(total, 150, 0));

    // Un abono baja el pendiente, no la comisión.
    let mut next = workday("w1", "exp-oct-2", vec![], json!({}));
    next["creditPayments"] = json!([{ "id": "p-1", "creditId": "c-1", "amount": 200_000, "method": "cash",
                                      "paidAt": "2026-10-20T10:00:00-05:00" }]);
    import_workday_sales(&pool, next).await.unwrap();
    let l = line(&pool, "2026-10-15", "w1").await;
    assert_eq!((l.credit_pending, l.commission_base), (300_000, total));
    // Otro período: nada pendiente.
    assert_eq!(line(&pool, "2026-09-15", "w1").await.credit_pending, 0);
}

/// Anular una venta cuya comisión ya se pagó la descuenta en el siguiente período, una sola vez.
#[sqlx::test(migrations = "./migrations")]
async fn voiding_a_sale_already_paid_takes_its_commission_back_in_the_next_period(pool: PgPool) {
    let sale_id = september_closed(&pool).await;
    import_workday_sales(
        &pool,
        workday("w1", "exp-oct", vec![paid_sale("sale-oct-200", 200, OCT_SALE, 20)], json!({})),
    )
    .await
    .unwrap();
    // Con una edición pendiente (bajó a 4): lo pagado sigue siendo el total con que se liquidó.
    send_edits(&pool, "w1", "exp-2", vec![edit("e1", 118, 1, SEP_SALE, QTY, 4)]).await;
    decide(&pool, "e1", "apply").await.unwrap();
    move_pending_to(&pool, "2026-10-20").await;

    let dto = || VoidSaleDto { target_status: SaleStatus::Cancelled, reason: "La devolvieron toda".into(), performed_by: None };
    void_sale(&pool, sale_id, dto()).await.unwrap();
    assert!(void_sale(&pool, sale_id, dto()).await.is_err());
    sqlx::query("UPDATE payroll_void_adjustments SET applied_on = '2026-10-20'").execute(&pool).await.unwrap();

    let oct = line(&pool, "2026-10-15", "w1").await;
    assert_eq!(oct.edit_adjustments_total, -TOTAL);
    assert_eq!(oct.commission_base, 20 * PRICE - TOTAL);
    let closed = close(&pool, "2026-10-15", "w1").await.created.remove(0);
    assert_eq!(closed.edit_adjustments_total, -TOTAL);
    let settled: Option<i64> = sqlx::query_scalar("SELECT settlement_id FROM payroll_void_adjustments")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(settled, Some(closed.id));
    assert_eq!(line(&pool, "2026-11-15", "w1").await.edit_adjustments_total, 0);
}
