//! Ediciones de ventas del celular (P3): `saleEdits` en la jornada → aplicación con Δ de stock
//! exacto, fiado, pagos, período liquidado → «en revisión» → decisión del administrador,
//! idempotencia por `(device_id, id)`, orden de revisiones y `saleEditDecisions` en la agenda.

use chrono::Utc;
use pos_lib::modules::agenda::publish;
use pos_lib::modules::sales::sale_edits::{decisions::sale_edit_decisions, service};
use pos_lib::modules::sales::workday_import::{import_workday_sales, WorkdaySalesImportReport};
use pos_lib::modules::seller_reports::validation::{self, ValidateDto};
use serde_json::{json, Value};
use sqlx::PgPool;

const BARCODE: &str = "7700000000043";
const PRICE: i64 = 100_000;
const QTY: i64 = 10;
const TOTAL: i64 = PRICE * QTY;
const SALE_AT: &str = "2026-12-22T09:41:07-05:00";
const DEVICE: &str = "movil-w1";
const R1: &str = "6f1c0c3e-8a0e-4c47-9b57-2f3f3f7a1a11";

async fn product(pool: &PgPool, name: &str, barcode: &str, stock: i32, allow_negative: bool) -> i32 {
    let category: i32 = sqlx::query_scalar("INSERT INTO categories (name) VALUES ($1) RETURNING id")
        .bind(format!("cat-{name}"))
        .fetch_one(pool)
        .await
        .unwrap();
    let product: i32 = sqlx::query_scalar("INSERT INTO products (category_id, name) VALUES ($1, $2) RETURNING id")
        .bind(category)
        .bind(name)
        .fetch_one(pool)
        .await
        .unwrap();
    sqlx::query_scalar(
        "INSERT INTO product_variants (product_id, attributes, barcode, price, stock, allow_negative)
         VALUES ($1, '{}'::jsonb, $2, $3, $4, $5) RETURNING id",
    )
    .bind(product)
    .bind(barcode)
    .bind(PRICE)
    .bind(stock)
    .bind(allow_negative)
    .fetch_one(pool)
    .await
    .unwrap()
}

/// Gomitas con 100 unidades.
async fn seed(pool: &PgPool) -> i32 {
    product(pool, "Gomitas 80 g", BARCODE, 100, true).await
}

async fn stock(pool: &PgPool, variant: i32) -> i32 {
    sqlx::query_scalar("SELECT stock FROM product_variants WHERE id = $1")
        .bind(variant)
        .fetch_one(pool)
        .await
        .unwrap()
}

fn sale(source_id: &str, local_id: i64, payments: Value) -> Value {
    json!({
        "id": source_id, "local_id": local_id, "invoice": format!("W1-{local_id}"), "visit_id": null,
        "customer_key": null, "created_at": SALE_AT, "observations": null, "status": "completed",
        "subtotal": TOTAL, "discount": 0, "tax": 0, "total": TOTAL,
        "items": [{ "barcode": BARCODE, "name": "Gomitas 80 g", "quantity": QTY,
                    "unit_price": PRICE, "discount": 0, "tax": 0, "subtotal": TOTAL }],
        "payments": payments
    })
}

fn paid_sale(source_id: &str, local_id: i64) -> Value {
    sale(source_id, local_id, json!([{ "method": "cash", "amount": TOTAL }]))
}

fn workday(export_id: &str, sales: Vec<Value>, extra: Value) -> Value {
    let mut file = json!({
        "schema_version": 1, "export_id": export_id, "exported_at": "2026-12-23T18:00:00-05:00",
        "source": { "application": "CashFlow-POS", "device_id": DEVICE },
        "worker": { "id": "w1", "name": "Andrés Rojas" }, "route": null,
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

/// Una edición de la venta local `local` que la deja con `qty` unidades y `credit` fiado.
/// `saleTotal` es la venta como la conoce el PC al llegar (siempre la original).
fn edit(id: &str, local: i64, revision: i64, qty: i64, credit: i64) -> Value {
    let total = PRICE * qty;
    let paid = total - credit;
    json!({
        "id": id, "localId": local, "baseRevision": revision - 1, "revision": revision,
        "editedAt": "2026-12-23T08:15:00-05:00", "reason": "error", "note": "Eran menos",
        "saleCreatedAt": SALE_AT, "saleTotal": TOTAL,
        "previous": { "total": TOTAL, "discount": 0, "notes": null, "paid": TOTAL, "credit": 0, "items": [] },
        "sale": {
            "observations": null, "subtotal": total, "discount": 0, "tax": 0, "total": total,
            "items": [{ "barcode": BARCODE, "name": "Gomitas 80 g", "quantity": qty,
                        "unit_price": PRICE, "discount": 0, "tax": 0, "subtotal": total }],
            "payments": if paid > 0 { json!([{ "method": "cash", "amount": paid, "declared": false }]) } else { json!([]) }
        },
        "credit": if credit > 0 { json!({ "id": format!("c-{id}"), "amount": credit, "dueDate": "2026-12-30" }) } else { Value::Null }
    })
}

fn with_edits(export_id: &str, edits: Vec<Value>) -> Value {
    workday(export_id, vec![], json!({ "saleEdits": edits }))
}

async fn import(pool: &PgPool, file: Value) -> WorkdaySalesImportReport {
    import_workday_sales(pool, file).await.unwrap()
}

async fn sale_pk(pool: &PgPool, local_id: i64) -> i32 {
    sqlx::query_scalar("SELECT sale_id FROM imported_workday_sales WHERE device_id = $1 AND source_local_id = $2")
        .bind(DEVICE)
        .bind(local_id)
        .fetch_one(pool)
        .await
        .unwrap()
}

async fn sale_qty(pool: &PgPool, sale_id: i32) -> i64 {
    sqlx::query_scalar("SELECT COALESCE(SUM(quantity), 0)::bigint FROM sale_items WHERE sale_id = $1")
        .bind(sale_id)
        .fetch_one(pool)
        .await
        .unwrap()
}

async fn sale_total(pool: &PgPool, sale_id: i32) -> i64 {
    sqlx::query_scalar("SELECT total FROM sales WHERE id = $1").bind(sale_id).fetch_one(pool).await.unwrap()
}

async fn payments_sum(pool: &PgPool, sale_id: i32) -> i64 {
    sqlx::query_scalar("SELECT COALESCE(SUM(amount), 0)::bigint FROM sale_payments WHERE sale_id = $1")
        .bind(sale_id)
        .fetch_one(pool)
        .await
        .unwrap()
}

async fn revision(pool: &PgPool, local_id: i64) -> i32 {
    sqlx::query_scalar("SELECT revision FROM imported_workday_sales WHERE device_id = $1 AND source_local_id = $2")
        .bind(DEVICE)
        .bind(local_id)
        .fetch_one(pool)
        .await
        .unwrap()
}

/// `(estado, motivo)` de una edición.
async fn status(pool: &PgPool, edit_id: &str) -> (String, Option<String>) {
    sqlx::query_as("SELECT status, status_note FROM mobile_sale_edits WHERE device_id = $1 AND edit_id = $2")
        .bind(DEVICE)
        .bind(edit_id)
        .fetch_one(pool)
        .await
        .unwrap_or_else(|error| panic!("la edición {edit_id} no quedó registrada: {error}"))
}

async fn active_credit(pool: &PgPool, source_sale_id: &str) -> Option<i64> {
    sqlx::query_scalar("SELECT total FROM fiados WHERE device_id = $1 AND source_sale_id = $2 AND status = 'active'")
        .bind(DEVICE)
        .bind(source_sale_id)
        .fetch_optional(pool)
        .await
        .unwrap()
}

/// El stock siempre cuadra: inicial − lo que la venta tiene hoy (+ lo devuelto).
async fn assert_stock(pool: &PgPool, variant: i32, initial: i32, sale_id: i32, returned: i32) {
    let expected = i64::from(initial) - sale_qty(pool, sale_id).await + i64::from(returned);
    assert_eq!(i64::from(stock(pool, variant).await), expected, "el stock debe cuadrar con la venta");
}

const SOLD: &str = "sale-shift-w1-1-118";

#[sqlx::test(migrations = "./migrations")]
async fn quantity_change_moves_stock_by_the_exact_difference(pool: PgPool) {
    let gom = seed(&pool).await;
    import(&pool, workday("exp-1", vec![paid_sale(SOLD, 118)], json!({}))).await;
    let sale_id = sale_pk(&pool, 118).await;
    assert_eq!(stock(&pool, gom).await, 90);

    // 10 → 4: el stock SUBE 6.
    let report = import(&pool, with_edits("exp-2", vec![edit("e1", 118, 1, 4, 0)])).await;
    assert_eq!((report.sale_edits.received, report.sale_edits.applied), (1, 1), "{:?}", report.sale_edits);
    assert_eq!(status(&pool, "e1").await.0, "applied");
    assert_eq!(stock(&pool, gom).await, 96);
    assert_eq!(sale_qty(&pool, sale_id).await, 4);
    assert_eq!(sale_total(&pool, sale_id).await, 4 * PRICE);
    assert_eq!(payments_sum(&pool, sale_id).await, 4 * PRICE, "los pagos suman el total nuevo");
    assert_eq!(revision(&pool, 118).await, 1);
    let (method, source): (String, String) =
        sqlx::query_as("SELECT method::text, method_source FROM sale_payments WHERE sale_id = $1")
            .bind(sale_id)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!((method.as_str(), source.as_str()), ("cash", "default"), "declared:false = «Pagado (sin método)»");

    // Antes → ahora, guardado para mostrarlo.
    let (changes, base_delta, decided_by): (Value, i64, Option<String>) =
        sqlx::query_as("SELECT changes_json, base_delta, decided_by FROM mobile_sale_edits WHERE edit_id = 'e1'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert!(changes["summary"][0].as_str().unwrap().contains("10 → 4"), "{changes}");
    assert_eq!(changes["fields"]["total"]["before"], TOTAL);
    assert_eq!(changes["fields"]["total"]["after"], 4 * PRICE);
    assert_eq!(base_delta, 4 * PRICE - TOTAL);
    assert_eq!(decided_by.as_deref(), Some("automático"));

    // 4 → 12 (revisión 2): el stock BAJA 8.
    import(&pool, with_edits("exp-3", vec![edit("e2", 118, 2, 12, 0)])).await;
    assert_eq!(status(&pool, "e2").await.0, "applied");
    assert_eq!(stock(&pool, gom).await, 88);
    assert_eq!(sale_total(&pool, sale_id).await, 12 * PRICE);
    assert_eq!(revision(&pool, 118).await, 2);
    assert_stock(&pool, gom, 100, sale_id, 0).await;

    // Una sola línea de venta con el movimiento exacto (no «borrar y volver a descontar»).
    let movements: Vec<(String, i32)> = sqlx::query_as(
        "SELECT movement_type::text, quantity FROM inventory_movements WHERE variant_id = $1 ORDER BY id",
    )
    .bind(gom)
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        movements.iter().map(|m| (m.0.as_str(), m.1)).collect::<Vec<_>>(),
        vec![("sale", 10), ("manual_in", 6), ("sale", 8)]
    );
    let audits: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM audit_events WHERE action = 'edit_mobile_sale'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(audits, 2);
}

#[sqlx::test(migrations = "./migrations")]
async fn credit_is_created_updated_and_voided_with_the_edit(pool: PgPool) {
    let gom = seed(&pool).await;
    import(&pool, workday("exp-1", vec![paid_sale(SOLD, 118)], json!({}))).await;
    let sale_id = sale_pk(&pool, 118).await;
    assert_eq!(active_credit(&pool, SOLD).await, None);

    // Pagado → fiado de 400.000 (el vendedor no cobró todo).
    import(&pool, with_edits("exp-2", vec![edit("e1", 118, 1, 10, 400_000)])).await;
    assert_eq!(status(&pool, "e1").await.0, "applied");
    assert_eq!(active_credit(&pool, SOLD).await, Some(400_000));
    assert_eq!(payments_sum(&pool, sale_id).await, TOTAL - 400_000);
    assert_eq!(stock(&pool, gom).await, 90, "sin cambio de cantidad no se mueve stock");

    // El fiado baja y la cantidad cambia a la vez.
    import(&pool, with_edits("exp-3", vec![edit("e2", 118, 2, 8, 100_000)])).await;
    assert_eq!(status(&pool, "e2").await.0, "applied");
    assert_eq!(active_credit(&pool, SOLD).await, Some(100_000));
    assert_eq!(payments_sum(&pool, sale_id).await + 100_000, 8 * PRICE);
    assert_eq!(stock(&pool, gom).await, 92);
    let fiados: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM fiados WHERE source_sale_id = $1")
        .bind(SOLD)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(fiados, 1, "el mismo fiado se actualiza, no se duplica");

    // Fiado → todo pagado: el fiado se anula.
    import(&pool, with_edits("exp-4", vec![edit("e3", 118, 3, 8, 0)])).await;
    assert_eq!(status(&pool, "e3").await.0, "applied");
    assert_eq!(active_credit(&pool, SOLD).await, None);
    let (state, reason): (String, Option<String>) =
        sqlx::query_as("SELECT status, void_reason FROM fiados WHERE source_sale_id = $1")
            .bind(SOLD)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!((state.as_str(), reason.as_deref()), ("voided", Some("Edición de venta")));
    assert_eq!(payments_sum(&pool, sale_id).await, 8 * PRICE);

    // Y otra vez a fiado: el mismo fiado anulado no se reutiliza con otro id, se crea uno nuevo.
    import(&pool, with_edits("exp-5", vec![edit("e4", 118, 4, 8, 200_000)])).await;
    assert_eq!(status(&pool, "e4").await.0, "applied");
    assert_eq!(active_credit(&pool, SOLD).await, Some(200_000));
}

#[sqlx::test(migrations = "./migrations")]
async fn credit_with_payments_cannot_be_lowered_or_removed(pool: PgPool) {
    let _ = seed(&pool).await;
    let credit_sale = sale(SOLD, 118, json!([{ "method": "cash", "amount": 600_000 }]));
    import(
        &pool,
        workday(
            "exp-1",
            vec![credit_sale],
            json!({ "creditSales": [{ "id": "c-1", "saleId": SOLD, "storeId": "TDA:5", "storeName": "La Esquina",
                                       "date": "2026-12-22", "dueDate": "2026-12-29", "amount": 400_000 }] }),
        ),
    )
    .await;
    assert_eq!(active_credit(&pool, SOLD).await, Some(400_000));
    // El cliente ya abonó 300.000.
    sqlx::query(
        "INSERT INTO fiado_payments (fiado_id, origin, amount, method, paid_at, created_by)
         SELECT id, 'pc', 300000, 'cash', NOW(), 'test' FROM fiados WHERE source_sale_id = $1",
    )
    .bind(SOLD)
    .execute(&pool)
    .await
    .unwrap();

    // Bajar el fiado por debajo de lo abonado: rechazada, con motivo.
    import(&pool, with_edits("exp-2", vec![edit("e1", 118, 1, 10, 200_000)])).await;
    let (state, note) = status(&pool, "e1").await;
    assert_eq!(state, "rejected");
    assert!(note.unwrap().contains("menor que lo ya abonado"));

    // Quitar el fiado con abonos: queda en revisión y ni el administrador puede forzarlo.
    import(&pool, with_edits("exp-3", vec![edit("e2", 118, 2, 10, 0)])).await;
    assert_eq!(status(&pool, "e2").await.0, "en_revision");
    let id: i64 = sqlx::query_scalar("SELECT id FROM mobile_sale_edits WHERE edit_id = 'e2'").fetch_one(&pool).await.unwrap();
    let error = service::decide(
        &pool,
        id,
        service::DecideDto { decision: "apply".into(), note: None, performed_by: Some("andres".into()) },
    )
    .await
    .unwrap_err()
    .to_string();
    assert!(error.contains("abonos"), "{error}");
    assert_eq!(active_credit(&pool, SOLD).await, Some(400_000), "nada cambió");
    // Sí puede rechazarla.
    let done = service::decide(
        &pool,
        id,
        service::DecideDto { decision: "reject".into(), note: Some("El cliente ya abonó".into()), performed_by: Some("andres".into()) },
    )
    .await
    .unwrap();
    assert_eq!((done.status.as_str(), done.decided_by.as_deref()), ("rejected", Some("andres")));
}

#[sqlx::test(migrations = "./migrations")]
async fn sale_with_an_attributed_return_cannot_drop_below_what_was_returned(pool: PgPool) {
    let gom = seed(&pool).await;
    let report = json!({
        "id": R1, "createdAt": Utc::now().to_rfc3339(), "reportDate": "2026-12-22", "storeId": "TDA:5",
        "storeName": "La Esquina", "reason": "damaged", "kind": "return", "note": "Rotas",
        "items": [{ "productId": BARCODE, "name": "Gomitas 80 g", "quantity": 4 }],
        "saleLocalId": 118, "saleInvoice": "W1-118", "saleCreatedAt": SALE_AT, "saleTotal": TOTAL
    });
    import(&pool, workday("exp-1", vec![paid_sale(SOLD, 118)], json!({ "returnReports": [report] }))).await;
    let pk: i64 = sqlx::query_scalar("SELECT id FROM seller_return_reports WHERE report_id = $1::uuid")
        .bind(R1)
        .fetch_one(&pool)
        .await
        .unwrap();
    validation::validate(
        &pool,
        pk,
        ValidateDto { decision: "accepted".into(), performed_by: Some("andres".into()), ..Default::default() },
    )
    .await
    .unwrap();
    let sale_id = sale_pk(&pool, 118).await;
    assert_eq!(stock(&pool, gom).await, 94);

    // Dejar 3 cuando ya se devolvieron 4: rechazada con motivo y sin tocar nada.
    import(&pool, with_edits("exp-2", vec![edit("e1", 118, 1, 3, 0)])).await;
    let (state, note) = status(&pool, "e1").await;
    assert_eq!(state, "rejected");
    assert!(note.unwrap().contains("devueltas"), "motivo claro");
    assert_eq!(sale_qty(&pool, sale_id).await, 10);
    assert_eq!(stock(&pool, gom).await, 94);

    // Dejar 6 (≥ 4) sí: el stock sube lo que dejó de venderse (10 → 6 = +4).
    import(&pool, with_edits("exp-3", vec![edit("e2", 118, 2, 6, 0)])).await;
    assert_eq!(status(&pool, "e2").await.0, "applied");
    assert_eq!(stock(&pool, gom).await, 98);
    assert_stock(&pool, gom, 100, sale_id, 4).await;
}

async fn close_period(pool: &PgPool) {
    sqlx::query(
        "INSERT INTO payroll_settlements
             (worker_id, worker_name, period_kind, period_start, period_end, currency_decimals, base_salary,
              salary_period, proration_num, proration_den, base_amount, sales_count, sales_total,
              returns_total, commission_base, receives_commission, commission_basis, commission_bps,
              commission_amount, total_pay, formula)
         VALUES ('w1', 'Andrés Rojas', 'monthly', '2026-12-01', '2026-12-31', 2, 0, 'monthly', 1, 1, 0, 1,
                 1000000, 0, 1000000, FALSE, 'total', 0, 0, 0, 'prueba')",
    )
    .execute(pool)
    .await
    .unwrap();
}

#[sqlx::test(migrations = "./migrations")]
async fn closed_period_goes_to_review_then_the_admin_applies_or_rejects(pool: PgPool) {
    let gom = seed(&pool).await;
    import(
        &pool,
        workday("exp-1", vec![paid_sale(SOLD, 118), paid_sale("sale-shift-w1-1-119", 119)], json!({})),
    )
    .await;
    close_period(&pool).await;
    let sale_id = sale_pk(&pool, 118).await;
    let other_sale = sale_pk(&pool, 119).await;
    assert_eq!(stock(&pool, gom).await, 80);

    let report = import(
        &pool,
        with_edits("exp-2", vec![edit("e1", 118, 1, 4, 0), edit("e2", 119, 1, 5, 0)]),
    )
    .await;
    assert_eq!((report.sale_edits.en_revision, report.sale_edits.applied), (2, 0), "{:?}", report.sale_edits);
    let (state, note) = status(&pool, "e1").await;
    assert_eq!(state, "en_revision");
    assert!(note.unwrap().contains("liquidado"));
    // Nada se tocó: ni la venta ni el stock.
    assert_eq!((sale_qty(&pool, sale_id).await, stock(&pool, gom).await), (10, 80));
    assert_eq!(revision(&pool, 118).await, 0);
    // El celular la ve «pendiente» con su motivo (no silencioso).
    let published = sale_edit_decisions(&pool, "w1", Utc::now()).await.unwrap();
    assert_eq!(published.len(), 2);
    assert!(published.iter().all(|d| d.status == "en_revision" && d.note.is_some()));
    assert_eq!(service::open_count(&pool).await.unwrap(), 2);

    // Bandeja: con el diff y la estimación de comisión.
    let open = service::list(&pool, service::SaleEditFilter { status: Some("open".into()), ..Default::default() })
        .await
        .unwrap();
    assert_eq!(open.len(), 2);
    let first = open.iter().find(|e| e.edit_id == "e1").unwrap();
    assert_eq!(first.base_delta, 4 * PRICE - TOTAL);
    assert!(first.changes_json.as_ref().unwrap()["summary"][0].as_str().unwrap().contains("10 → 4"));
    assert_eq!(first.store_name, None);
    assert_eq!(first.sale_invoice.as_deref(), Some("W1-118"));

    // Rechazar exige motivo.
    let no_note = service::decide(
        &pool,
        first.id,
        service::DecideDto { decision: "reject".into(), note: None, performed_by: Some("andres".into()) },
    )
    .await;
    assert!(no_note.is_err());

    // Aplicar (e1): se aplica de verdad, queda quién decidió y que el período estaba cerrado.
    let applied = service::decide(
        &pool,
        first.id,
        service::DecideDto { decision: "apply".into(), note: None, performed_by: Some("andres".into()) },
    )
    .await
    .unwrap();
    assert_eq!((applied.status.as_str(), applied.decided_by.as_deref(), applied.period_closed), ("applied", Some("andres"), true));
    assert_eq!(sale_qty(&pool, sale_id).await, 4);
    assert_eq!(stock(&pool, gom).await, 86);
    assert_eq!(revision(&pool, 118).await, 1);
    let settlements: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM payroll_settlements").fetch_one(&pool).await.unwrap();
    assert_eq!(settlements, 1, "la liquidación cerrada no se toca");

    // Rechazar (e2): la venta queda como estaba.
    let second = open.iter().find(|e| e.edit_id == "e2").unwrap();
    let rejected = service::decide(
        &pool,
        second.id,
        service::DecideDto { decision: "reject".into(), note: Some("No la acordamos".into()), performed_by: Some("andres".into()) },
    )
    .await
    .unwrap();
    assert_eq!((rejected.status.as_str(), rejected.decided_by.as_deref()), ("rejected", Some("andres")));
    assert!(rejected.status_note.unwrap().contains("No la acordamos"));
    assert_eq!(sale_qty(&pool, other_sale).await, 10);
    assert_eq!(stock(&pool, gom).await, 86);

    // Ya decididas: no se deciden dos veces.
    assert!(service::decide(
        &pool,
        first.id,
        service::DecideDto { decision: "reject".into(), note: Some("otra vez".into()), performed_by: None },
    )
    .await
    .is_err());
    assert_eq!(service::open_count(&pool).await.unwrap(), 0);
    let actions: Vec<(String,)> = sqlx::query_as(
        "SELECT action FROM audit_events WHERE action IN ('hold_mobile_sale_edit', 'edit_mobile_sale', 'reject_mobile_sale_edit') ORDER BY id",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        actions.into_iter().map(|a| a.0).collect::<Vec<_>>(),
        ["hold_mobile_sale_edit", "hold_mobile_sale_edit", "edit_mobile_sale", "reject_mobile_sale_edit"]
    );
    // El celular recibe lo decidido.
    let published = sale_edit_decisions(&pool, "w1", Utc::now()).await.unwrap();
    let by_id = |id: &str| published.iter().find(|d| d.edit_id == id).unwrap().status.clone();
    assert_eq!((by_id("e1").as_str(), by_id("e2").as_str()), ("applied", "rejected"));
}

#[sqlx::test(migrations = "./migrations")]
async fn resending_is_idempotent_and_revisions_keep_their_order(pool: PgPool) {
    let gom = seed(&pool).await;
    import(&pool, workday("exp-1", vec![paid_sale(SOLD, 118)], json!({}))).await;
    let sale_id = sale_pk(&pool, 118).await;

    // Revisión 2 y 1 en la misma jornada y al revés: se aplican en orden y gana la 2.
    let first = import(&pool, with_edits("exp-2", vec![edit("e2", 118, 2, 6, 0), edit("e1", 118, 1, 4, 0)])).await;
    assert_eq!(first.sale_edits.applied, 2, "{:?}", first.sale_edits);
    assert_eq!((sale_qty(&pool, sale_id).await, revision(&pool, 118).await), (6, 2));
    assert_eq!(stock(&pool, gom).await, 94);

    // La misma edición dentro de otra jornada (el celular reenvía hasta confirmar): no duplica.
    let again = import(&pool, with_edits("exp-3", vec![edit("e2", 118, 2, 6, 0)])).await;
    assert_eq!((again.sale_edits.duplicates, again.sale_edits.applied), (1, 0));
    assert_eq!((sale_qty(&pool, sale_id).await, stock(&pool, gom).await), (6, 94));
    let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM mobile_sale_edits").fetch_one(&pool).await.unwrap();
    assert_eq!(rows, 2);

    // Reimportar el MISMO archivo (misma huella) tampoco repite nada.
    let replay = import(&pool, with_edits("exp-3", vec![edit("e2", 118, 2, 6, 0)])).await;
    assert!(replay.replayed);
    assert_eq!(stock(&pool, gom).await, 94);

    // Una revisión menor (con otro id) llega tarde: se ignora con motivo.
    let old = import(&pool, with_edits("exp-4", vec![edit("e-old", 118, 1, 2, 0)])).await;
    assert_eq!(old.sale_edits.superseded, 1);
    let (state, note) = status(&pool, "e-old").await;
    assert_eq!(state, "superseded");
    assert!(note.unwrap().contains("revisión 2"));
    assert_eq!((sale_qty(&pool, sale_id).await, stock(&pool, gom).await), (6, 94));

    // Una mayor sí se aplica (aunque falte la intermedia).
    import(&pool, with_edits("exp-5", vec![edit("e4", 118, 4, 9, 0)])).await;
    assert_eq!(status(&pool, "e4").await.0, "applied");
    assert_eq!((sale_qty(&pool, sale_id).await, stock(&pool, gom).await, revision(&pool, 118).await), (9, 91, 4));
    assert_stock(&pool, gom, 100, sale_id, 0).await;
}

#[sqlx::test(migrations = "./migrations")]
async fn an_edit_on_a_missing_rejected_or_voided_sale_is_explicit(pool: PgPool) {
    let gom = seed(&pool).await;
    // Una venta mal armada (subtotal ≠ líneas): se rechaza al importarla, sin reintento posible.
    let mut broken = paid_sale("sale-shift-w1-1-500", 500);
    broken["subtotal"] = json!(TOTAL + 1);
    let imported = import(&pool, workday("exp-1", vec![paid_sale(SOLD, 118), broken], json!({}))).await;
    assert_eq!(imported.rejected.len(), 1);
    let sale_id = sale_pk(&pool, 118).await;

    let report = import(
        &pool,
        with_edits(
            "exp-2",
            vec![edit("e-missing", 999, 1, 4, 0), edit("e-rejected", 500, 1, 4, 0), edit("e-voided", 118, 1, 4, 0)],
        ),
    )
    .await;
    // Inexistente: huérfana, visible y con motivo (se reintenta si la venta llega).
    let (state, note) = status(&pool, "e-missing").await;
    assert_eq!(state, "orphan");
    assert!(note.unwrap().contains("aún no está en el PC"));
    // Rechazada al importarse: rechazo explícito.
    let (state, note) = status(&pool, "e-rejected").await;
    assert_eq!(state, "rejected");
    assert!(note.unwrap().contains("rechazada al importarla"));
    assert_eq!(report.sale_edits.orphan, 1);
    // (e-voided se aplicó antes de anular: se anula ahora y se prueba en otro envío)
    assert_eq!(status(&pool, "e-voided").await.0, "applied");
    sqlx::query(
        "UPDATE sales SET status = 'cancelled', voided_at = NOW(), voided_by = 'andres', void_reason = 'Prueba'
          WHERE id = $1",
    )
    .bind(sale_id)
    .execute(&pool)
    .await
    .unwrap();
    import(&pool, with_edits("exp-3", vec![edit("e-after-void", 118, 2, 3, 0)])).await;
    let (state, note) = status(&pool, "e-after-void").await;
    assert_eq!(state, "rejected");
    assert!(note.unwrap().contains("anulada"));
    assert_eq!(stock(&pool, gom).await, 96, "una venta anulada no mueve stock con ediciones");

    // La venta huérfana llega después: la edición se aplica sola.
    import(&pool, workday("exp-4", vec![paid_sale("sale-shift-w1-4-999", 999)], json!({}))).await;
    assert_eq!(status(&pool, "e-missing").await.0, "applied");
    let late = sale_pk(&pool, 999).await;
    assert_eq!(sale_qty(&pool, late).await, 4);
    let published = sale_edit_decisions(&pool, "w1", Utc::now()).await.unwrap();
    assert_eq!(
        published.iter().find(|d| d.edit_id == "e-rejected").map(|d| (d.status.as_str(), d.sale_local_id)),
        Some(("rejected", 500))
    );
}

#[sqlx::test(migrations = "./migrations")]
async fn mismatched_sale_is_never_edited(pool: PgPool) {
    let gom = seed(&pool).await;
    import(&pool, workday("exp-1", vec![paid_sale(SOLD, 118)], json!({}))).await;
    // Celular reinstalado: el número 118 ahora es OTRA venta (otro total).
    let mut other = edit("e1", 118, 1, 4, 0);
    other["saleTotal"] = json!(TOTAL + 5);
    import(&pool, with_edits("exp-2", vec![other])).await;
    let (state, note) = status(&pool, "e1").await;
    assert_eq!(state, "rejected");
    assert!(note.unwrap().contains("no coincide"));
    let mut late = edit("e2", 118, 1, 4, 0);
    late["saleCreatedAt"] = json!("2026-12-22T10:41:07-05:00");
    import(&pool, with_edits("exp-3", vec![late])).await;
    assert_eq!(status(&pool, "e2").await.0, "rejected");
    assert_eq!(stock(&pool, gom).await, 90);
}

#[sqlx::test(migrations = "./migrations")]
async fn stock_never_goes_negative_on_its_own(pool: PgPool) {
    // 10 unidades, no permite negativo: la venta las deja en 0.
    let tight = product(&pool, "Gomitas 80 g", BARCODE, 10, false).await;
    import(&pool, workday("exp-1", vec![paid_sale(SOLD, 118)], json!({}))).await;
    let sale_id = sale_pk(&pool, 118).await;
    assert_eq!(stock(&pool, tight).await, 0);

    // Subir a 14 dejaría −4: no se aplica sola, queda en revisión con motivo y el stock sigue en 0.
    import(&pool, with_edits("exp-2", vec![edit("e1", 118, 1, 14, 0)])).await;
    let (state, note) = status(&pool, "e1").await;
    assert_eq!(state, "en_revision");
    assert!(note.unwrap().contains("negativo"));
    assert_eq!((stock(&pool, tight).await, sale_qty(&pool, sale_id).await), (0, 10));

    // Bajar siempre se puede (el stock sube).
    import(&pool, with_edits("exp-3", vec![edit("e2", 118, 2, 7, 0)])).await;
    assert_eq!(status(&pool, "e2").await.0, "applied");
    assert_eq!(stock(&pool, tight).await, 3);
    // e1 (revisión 1) quedó superada por la 2 aplicada: ya no espera al administrador.
    assert_eq!(status(&pool, "e1").await.0, "superseded");
    assert_eq!(service::open_count(&pool).await.unwrap(), 0);
}

#[sqlx::test(migrations = "./migrations")]
async fn an_old_workday_without_edits_imports_exactly_as_before(pool: PgPool) {
    let gom = seed(&pool).await;
    let plain = import(&pool, workday("exp-1", vec![paid_sale(SOLD, 118)], json!({}))).await;
    assert!(plain.sale_edits.is_empty());
    let json = serde_json::to_value(&plain).unwrap();
    assert!(json.get("sale_edits").is_none(), "el reporte no cambia cuando no hay ediciones");
    // Con la lista vacía tampoco.
    let empty = import(&pool, workday("exp-2", vec![], json!({ "saleEdits": [] }))).await;
    assert!(empty.sale_edits.is_empty());
    let rows: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM mobile_sale_edits").fetch_one(&pool).await.unwrap();
    assert_eq!((rows, stock(&pool, gom).await), (0, 90));
    // Y el archivo de agenda de ese trabajador no trae `saleEditDecisions`.
    let now = chrono::NaiveDate::from_ymd_opt(2026, 12, 23).unwrap().and_hms_opt(8, 0, 0).unwrap();
    let outs = publish::outputs(&pool, now).await.unwrap();
    let doc: Value = serde_json::from_slice(&outs.iter().find(|o| o.target == "agenda:w1").unwrap().bytes).unwrap();
    assert!(doc.get("saleEditDecisions").is_none());
    assert_eq!(doc["capabilities"]["saleEdits"], 1);
}

#[sqlx::test(migrations = "./migrations")]
async fn edits_made_before_sending_are_marked_without_moving_stock(pool: PgPool) {
    let gom = seed(&pool).await;
    // La venta viaja ya con 7 unidades y el bloque `edit` que dice que eran 10.
    let mut edited = sale(SOLD, 118, json!([{ "method": "cash", "amount": 7 * PRICE }]));
    edited["subtotal"] = json!(7 * PRICE);
    edited["total"] = json!(7 * PRICE);
    edited["items"][0]["quantity"] = json!(7);
    edited["items"][0]["subtotal"] = json!(7 * PRICE);
    edited["edit"] = json!({
        "id": "inline-1", "revision": 1, "edited_at": "2026-12-22T10:05:00-05:00", "reason": "discount",
        "note": "Eran 7",
        "previous": { "total": TOTAL, "discount": 0, "notes": null, "paid": TOTAL, "credit": 0,
                      "items": [{ "barcode": BARCODE, "name": "Gomitas 80 g", "quantity": 10, "unit_price": PRICE, "discount": 0 }] }
    });
    let report = import(&pool, workday("exp-1", vec![edited], json!({}))).await;
    assert_eq!(report.sale_edits.folded, 1, "{:?}", report.sale_edits);
    assert_eq!(stock(&pool, gom).await, 93, "la venta entra con lo que dice ahora: 7");
    let (folded, changes, state): (bool, Value, String) =
        sqlx::query_as("SELECT folded, changes_json, status FROM mobile_sale_edits WHERE edit_id = 'inline-1'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert!(folded && state == "applied");
    assert!(changes["summary"][0].as_str().unwrap().contains("10 → 7"), "{changes}");
    assert_eq!(revision(&pool, 118).await, 1);
    // No se publica como decisión (el celular no la espera) y cuenta como «editada» en su jornada.
    assert!(sale_edit_decisions(&pool, "w1", Utc::now()).await.unwrap().is_empty());
    let counts = service::counts_by_export(&pool).await.unwrap();
    assert_eq!((counts[0].export_id.as_str(), counts[0].folded, counts[0].applied), ("exp-1", 1, 0));
    // Una edición posterior de la revisión 2 se aplica sobre eso.
    import(&pool, with_edits("exp-2", vec![{
        let mut next = edit("e2", 118, 2, 5, 0);
        next["saleTotal"] = json!(7 * PRICE);
        next
    }]))
    .await;
    assert_eq!(status(&pool, "e2").await.0, "applied");
    assert_eq!(stock(&pool, gom).await, 95);
}

#[sqlx::test(migrations = "./migrations")]
async fn invalid_elements_are_rejected_with_a_reason_and_never_stop_the_workday(pool: PgPool) {
    let gom = seed(&pool).await;
    import(&pool, workday("exp-1", vec![paid_sale(SOLD, 118)], json!({}))).await;
    let mut bad_reason = edit("e-bad", 118, 1, 4, 0);
    bad_reason["reason"] = json!("capricho");
    let mut bad_total = edit("e-total", 118, 1, 4, 0);
    bad_total["sale"]["total"] = json!(1); // no cuadra con las líneas
    let no_id = json!({ "localId": 118, "revision": 1 });
    let report = import(&pool, with_edits("exp-2", vec![bad_reason, bad_total, no_id, edit("e-ok", 118, 1, 8, 0)])).await;
    assert_eq!(report.sale_edits.received, 4);
    assert_eq!(report.sale_edits.rejected, 2, "{:?}", report.sale_edits);
    assert_eq!(report.sale_edits.applied, 1);
    assert_eq!(report.sale_edits.errors.len(), 1, "sin id no se puede ni registrar");
    assert!(status(&pool, "e-bad").await.1.unwrap().contains("reason"));
    assert_eq!(status(&pool, "e-total").await.0, "rejected");
    assert_eq!(stock(&pool, gom).await, 92);
    // Una lista que no es lista: aviso, la jornada entra.
    let weird = import(&pool, workday("exp-3", vec![], json!({ "saleEdits": "hola" }))).await;
    assert_eq!(weird.sale_edits.errors.len(), 1);
}

#[sqlx::test(migrations = "./migrations")]
async fn the_agenda_publishes_one_decision_per_edit(pool: PgPool) {
    let _ = seed(&pool).await;
    import(&pool, workday("exp-1", vec![paid_sale(SOLD, 118)], json!({}))).await;
    import(&pool, with_edits("exp-2", vec![edit("e1", 118, 1, 4, 0), edit("e-orphan", 777, 1, 4, 0)])).await;
    let now = chrono::NaiveDate::from_ymd_opt(2026, 12, 23).unwrap().and_hms_opt(8, 0, 0).unwrap();
    let outs = publish::outputs(&pool, now).await.unwrap();
    let doc: Value = serde_json::from_slice(&outs.iter().find(|o| o.target == "agenda:w1").unwrap().bytes).unwrap();
    let list = doc["saleEditDecisions"].as_array().unwrap();
    assert_eq!(list.len(), 2);
    let find = |id: &str| list.iter().find(|d| d["editId"] == id).unwrap();
    assert_eq!(find("e1")["status"], "applied");
    assert_eq!((find("e1")["saleLocalId"].as_i64(), find("e1")["revision"].as_i64()), (Some(118), Some(1)));
    assert_eq!(find("e-orphan")["status"], "orphan");
    assert!(find("e-orphan")["note"].as_str().unwrap().contains("aún no está"));
    assert!(find("e1")["at"].as_str().unwrap().ends_with('Z'));
}

#[sqlx::test(migrations = "./migrations")]
async fn a_box_edit_moves_stock_in_exact_base_units(pool: PgPool) {
    let gom = seed(&pool).await;
    let box_price = 12 * PRICE;
    sqlx::query(
        "INSERT INTO product_presentations (variant_id, name, kind, units, barcode, price, for_sale)
         VALUES ($1, 'Caja x12', 'caja', 12, 'CAJA-1', $2, TRUE)",
    )
    .bind(gom)
    .bind(box_price)
    .execute(&pool)
    .await
    .unwrap();
    let line = |boxes: i64| {
        json!({ "barcode": "CAJA-1", "name": "Caja x12", "quantity": boxes, "unit_price": box_price,
                "discount": 0, "tax": 0, "subtotal": box_price * boxes })
    };
    let mut sold = paid_sale(SOLD, 118);
    sold["subtotal"] = json!(2 * box_price);
    sold["total"] = json!(2 * box_price);
    sold["items"] = json!([line(2)]);
    sold["payments"] = json!([{ "method": "cash", "amount": 2 * box_price }]);
    import(&pool, workday("exp-1", vec![sold], json!({}))).await;
    let sale_id = sale_pk(&pool, 118).await;
    assert_eq!(stock(&pool, gom).await, 76, "2 cajas = 24 unidades");

    let boxes_edit = |id: &str, revision: i64, boxes: i64| {
        let total = box_price * boxes;
        let mut value = edit(id, 118, revision, 1, 0);
        value["saleTotal"] = json!(2 * box_price);
        value["sale"] = json!({
            "observations": null, "subtotal": total, "discount": 0, "tax": 0, "total": total,
            "items": [line(boxes)], "payments": [{ "method": "cash", "amount": total }]
        });
        value
    };
    // 2 → 1 caja: el stock sube 12 (no «2 unidades»).
    import(&pool, with_edits("exp-2", vec![boxes_edit("e1", 1, 1)])).await;
    assert_eq!(status(&pool, "e1").await.0, "applied");
    assert_eq!((stock(&pool, gom).await, sale_qty(&pool, sale_id).await), (88, 12));
    let boxes: i32 = sqlx::query_scalar("SELECT quantity FROM sale_presentation_lines WHERE sale_id = $1")
        .bind(sale_id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(boxes, 1);
    // 1 → 3 cajas: baja 24.
    import(&pool, with_edits("exp-3", vec![boxes_edit("e2", 2, 3)])).await;
    assert_eq!(status(&pool, "e2").await.0, "applied");
    assert_eq!((stock(&pool, gom).await, sale_qty(&pool, sale_id).await), (64, 36));
    assert_eq!(payments_sum(&pool, sale_id).await, 3 * box_price);
    assert_stock(&pool, gom, 100, sale_id, 0).await;
}
