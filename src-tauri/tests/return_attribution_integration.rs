//! Devoluciones atribuidas a una venta (P2): vinculación, tope por venta, `regret`,
//! devolución de dinero sin duplicar stock y lo que el celular recibe en `returnValidations`.

use pos_lib::modules::agenda::publish::return_validations;
use pos_lib::modules::returns::{dto::VoidReturnDto, service as returns_service};
use pos_lib::modules::sales::workday_import::import_workday_sales;
use pos_lib::modules::seller_reports::money::{self, MoneyReturnDto};
use pos_lib::modules::seller_reports::service::{self, ReportFilter, SellerReport};
use pos_lib::modules::seller_reports::validation::{self, ValidateDto};
use serde_json::{json, Value};
use sqlx::PgPool;

const BARCODE: &str = "7700000000043";
const OTHER: &str = "7700000000999";
const PRICE: i64 = 100_000;
const QTY: i64 = 10;
const TOTAL: i64 = PRICE * QTY;
const SALE_AT: &str = "2026-12-22T09:41:07-05:00";
const R1: &str = "6f1c0c3e-8a0e-4c47-9b57-2f3f3f7a1a11";
const R2: &str = "6f1c0c3e-8a0e-4c47-9b57-2f3f3f7a1a22";
const R3: &str = "6f1c0c3e-8a0e-4c47-9b57-2f3f3f7a1a33";

async fn product(pool: &PgPool, name: &str, barcode: &str, stock: i32) -> i32 {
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
        "INSERT INTO product_variants (product_id, attributes, barcode, price, stock)
         VALUES ($1, '{}'::jsonb, $2, $3, $4) RETURNING id",
    )
    .bind(product)
    .bind(barcode)
    .bind(PRICE)
    .bind(stock)
    .fetch_one(pool)
    .await
    .unwrap()
}

/// Gomitas (vendidas en la venta) y otro producto que NO está en la venta. Devuelve la variante de gomitas.
async fn seed(pool: &PgPool) -> i32 {
    let gomitas = product(pool, "Gomitas 80 g", BARCODE, 100).await;
    product(pool, "Chocolatina", OTHER, 50).await;
    gomitas
}

async fn stock(pool: &PgPool, variant: i32) -> i32 {
    sqlx::query_scalar("SELECT stock FROM product_variants WHERE id = $1")
        .bind(variant)
        .fetch_one(pool)
        .await
        .unwrap()
}

fn sale(source_id: &str, local_id: i64) -> Value {
    json!({
        "id": source_id, "local_id": local_id, "invoice": format!("W1-{local_id}"), "visit_id": null,
        "customer_key": null, "created_at": SALE_AT, "observations": null, "status": "completed",
        "subtotal": TOTAL, "discount": 0, "tax": 0, "total": TOTAL,
        "items": [{ "barcode": BARCODE, "name": "Gomitas 80 g", "quantity": QTY,
                    "unit_price": PRICE, "discount": 0, "tax": 0, "subtotal": TOTAL }],
        "payments": [{ "method": "cash", "amount": TOTAL }]
    })
}

fn workday(export_id: &str, sales: Vec<Value>, reports: Vec<Value>) -> Value {
    json!({
        "schema_version": 1, "export_id": export_id, "exported_at": "2026-12-22T18:00:00-05:00",
        "source": { "application": "CashFlow-POS", "device_id": "movil-w1" },
        "worker": { "id": "w1", "name": "Andrés Rojas" }, "route": null,
        "shift": { "id": format!("shift-{export_id}"), "opened_at": "2026-12-22T09:00:00-05:00",
                   "closed_at": "2026-12-22T17:00:00-05:00", "timezone": "America/Bogota",
                   "start_location": null, "end_location": null, "breaks": [] },
        "cash": null, "customers_registered": [], "visits": [], "sales": sales,
        "returnReports": reports
    })
}

/// Informe de la venta local 118 (por defecto cuadra con la venta del PC).
fn report(id: &str, reason: &str, lines: &[(&str, &str, i64)], sale_local_id: Option<i64>) -> Value {
    let mut value = json!({
        "id": id, "createdAt": chrono::Utc::now().to_rfc3339(), "reportDate": "2026-12-22",
        "storeId": "TDA:5", "storeName": "Tienda La Esquina", "reason": reason,
        "kind": if reason == "regret" { "regret" } else { "return" },
        "note": "Declarada por el vendedor",
        "items": lines.iter().map(|(code, name, qty)| json!({ "productId": code, "name": name, "quantity": qty })).collect::<Vec<_>>()
    });
    if let Some(local) = sale_local_id {
        value["saleLocalId"] = json!(local);
        value["saleInvoice"] = json!(format!("W1-{local}"));
        value["saleCreatedAt"] = json!(SALE_AT);
        value["saleTotal"] = json!(TOTAL);
    }
    value
}

fn gomitas(qty: i64) -> Vec<(&'static str, &'static str, i64)> {
    vec![(BARCODE, "Gomitas 80 g", qty)]
}

async fn pk(pool: &PgPool, report_id: &str) -> i64 {
    sqlx::query_scalar("SELECT id FROM seller_return_reports WHERE report_id = $1::uuid")
        .bind(report_id)
        .fetch_one(pool)
        .await
        .unwrap()
}

async fn get(pool: &PgPool, report_id: &str) -> SellerReport {
    service::get(pool, pk(pool, report_id).await).await.unwrap()
}

fn accept() -> ValidateDto {
    ValidateDto { decision: "accepted".into(), performed_by: Some("andres".into()), ..Default::default() }
}

fn accept_without_sale(note: &str) -> ValidateDto {
    ValidateDto {
        decision: "accepted".into(),
        note: Some(note.into()),
        accept_without_sale: true,
        performed_by: Some("andres".into()),
        ..Default::default()
    }
}

async fn sale_pk(pool: &PgPool, local_id: i64) -> i32 {
    sqlx::query_scalar("SELECT sale_id FROM imported_workday_sales WHERE device_id = 'movil-w1' AND source_local_id = $1")
        .bind(local_id)
        .fetch_one(pool)
        .await
        .unwrap()
}

#[sqlx::test(migrations = "./migrations")]
async fn sale_found_in_the_same_workday_links_and_accepting_restocks(pool: PgPool) {
    let gom = seed(&pool).await;
    let outcome = import_workday_sales(
        &pool,
        workday("exp-1", vec![sale("sale-shift-w1-1-118", 118)], vec![report(R1, "damaged", &gomitas(4), Some(118))]),
    )
    .await
    .unwrap();
    assert_eq!(outcome.rejected, vec![]);
    assert_eq!(outcome.return_reports.stored, 1);
    assert_eq!(stock(&pool, gom).await, 90, "la venta bajó 10");

    let linked = get(&pool, R1).await;
    assert_eq!(linked.sale_link, "linked");
    assert_eq!(linked.sale_id, Some(sale_pk(&pool, 118).await));
    assert_eq!(linked.sale_number.as_deref(), Some("W1-118"));
    assert_eq!(linked.items.0[0].sold_qty, Some(10));

    // Atribuido a esa venta (detalle de la venta).
    let for_sale = service::list_for_sale(&pool, linked.sale_id.unwrap()).await.unwrap();
    assert_eq!(for_sale.len(), 1);

    let done = validation::validate(&pool, linked.id, accept()).await.unwrap();
    assert_eq!((done.validation_status.as_str(), done.stock_applied), ("accepted", true));
    assert_eq!(stock(&pool, gom).await, 94);
}

#[sqlx::test(migrations = "./migrations")]
async fn sale_not_found_stays_pending_and_can_be_linked_by_hand(pool: PgPool) {
    let gom = seed(&pool).await;
    // La venta 118 existe, pero el informe apunta a un número que el PC no tiene (999).
    import_workday_sales(&pool, workday("exp-1", vec![sale("sale-shift-w1-1-118", 118)], vec![]))
        .await
        .unwrap();
    import_workday_sales(&pool, workday("exp-2", vec![], vec![report(R1, "damaged", &gomitas(3), Some(999))]))
        .await
        .unwrap();
    let pending = get(&pool, R1).await;
    assert_eq!((pending.sale_link.as_str(), pending.sale_id), ("pending", None));
    assert_eq!(pending.items.0[0].sold_qty, None);

    // Aceptar mercancía de una venta sin vincular exige confirmar «Aceptar sin venta» con nota.
    let blocked = validation::validate(&pool, pending.id, accept()).await.unwrap_err().to_string();
    assert!(blocked.contains("vinculada"), "{blocked}");
    let no_note = ValidateDto { accept_without_sale: true, ..accept() };
    assert!(validation::validate(&pool, pending.id, no_note).await.is_err(), "sin nota no vale");
    assert_eq!(stock(&pool, gom).await, 90, "nada se aplicó");

    // La bandeja ofrece candidatas y el administrador vincula a mano.
    let candidates = money::search_sales(&pool, pending.id, None).await.unwrap();
    assert_eq!(candidates.len(), 1);
    assert_eq!(candidates[0].local_id, Some(118));
    let sale_id = candidates[0].id;
    let manual = money::link_to_sale(&pool, pending.id, sale_id, Some("andres".into())).await.unwrap();
    assert_eq!((manual.sale_link.as_str(), manual.linked_by.as_deref(), manual.sale_id), ("linked", Some("andres"), Some(sale_id)));
    assert_eq!(manual.items.0[0].sold_qty, Some(10));
    let audits: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM audit_events WHERE action = 'seller_return_report.linked'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(audits, 1);

    let done = validation::validate(&pool, pending.id, accept()).await.unwrap();
    assert_eq!(done.validation_status, "accepted");
    assert_eq!(stock(&pool, gom).await, 93);
    // Ya validado: el enlace no se cambia.
    assert!(money::unlink(&pool, pending.id, None).await.is_err());
}

#[sqlx::test(migrations = "./migrations")]
async fn pending_report_links_itself_when_its_sale_arrives_and_expires_after_30_days(pool: PgPool) {
    seed(&pool).await;
    import_workday_sales(
        &pool,
        workday("exp-1", vec![], vec![
            report(R1, "damaged", &gomitas(2), Some(118)),
            report(R2, "damaged", &gomitas(2), Some(555)),
        ]),
    )
    .await
    .unwrap();
    assert_eq!(get(&pool, R1).await.sale_link, "pending");

    // El informe R2 espera hace más de 30 días.
    // Un informe VIEJO en el celular pero recién recibido (un mes sin sincronizar) todavía espera a su venta.
    sqlx::query("UPDATE seller_return_reports SET reported_at = NOW() - INTERVAL '40 days' WHERE report_id = $1::uuid")
        .bind(R2)
        .execute(&pool)
        .await
        .unwrap();
    service::list(&pool, ReportFilter::default()).await.unwrap();
    assert_eq!(get(&pool, R2).await.sale_link, "pending", "el plazo cuenta desde que llegó al PC");
    sqlx::query("UPDATE seller_return_reports SET received_at = NOW() - INTERVAL '31 days' WHERE report_id = $1::uuid")
        .bind(R2)
        .execute(&pool)
        .await
        .unwrap();

    // Llega otra jornada con la venta 118: se vincula sola; R2 pasa a «sin venta».
    import_workday_sales(&pool, workday("exp-2", vec![sale("sale-shift-w1-2-118", 118)], vec![]))
        .await
        .unwrap();
    let linked = get(&pool, R1).await;
    assert_eq!(linked.sale_link, "linked");
    assert_eq!(linked.items.0[0].sold_qty, Some(10));
    let expired = get(&pool, R2).await;
    assert_eq!((expired.sale_link.as_str(), expired.sale_local_id), ("none", Some(555)));
}

#[sqlx::test(migrations = "./migrations")]
async fn a_sale_that_does_not_match_is_mismatch_and_does_not_count(pool: PgPool) {
    let gom = seed(&pool).await;
    let mut wrong = report(R1, "damaged", &gomitas(3), Some(118));
    wrong["saleTotal"] = json!(TOTAL + 1); // el celular se reinstaló: otro total con el mismo número
    import_workday_sales(&pool, workday("exp-1", vec![sale("sale-shift-w1-1-118", 118)], vec![wrong]))
        .await
        .unwrap();
    let mismatch = get(&pool, R1).await;
    assert_eq!(mismatch.sale_link, "mismatch");
    assert_eq!(mismatch.items.0[0].sold_qty, None, "no suma a lo devuelto");
    assert!(validation::validate(&pool, mismatch.id, accept()).await.is_err());
    // Con confirmación y nota se acepta; queda marcado en la auditoría.
    let done = validation::validate(&pool, mismatch.id, accept_without_sale("El vendedor cambió de celular")).await.unwrap();
    assert_eq!(done.validation_status, "accepted");
    assert_eq!(stock(&pool, gom).await, 93);
    let flagged: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM audit_events WHERE action = 'seller_return_report.validated.accepted'
            AND metadata->>'accepted_without_sale' = 'true'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(flagged, 1);
}

#[sqlx::test(migrations = "./migrations")]
async fn returns_cannot_exceed_what_was_sold_minus_what_was_already_returned(pool: PgPool) {
    let gom = seed(&pool).await;
    import_workday_sales(
        &pool,
        workday("exp-1", vec![sale("sale-shift-w1-1-118", 118)], vec![
            report(R1, "damaged", &gomitas(6), Some(118)),
            report(R2, "expired", &gomitas(6), Some(118)),
            report(R3, "other", &gomitas(1), Some(118)),
        ]),
    )
    .await
    .unwrap();
    validation::validate(&pool, pk(&pool, R1).await, accept()).await.unwrap();
    assert_eq!(stock(&pool, gom).await, 96);

    // Quedan 4: aceptar 6 más pasa lo vendido y no mueve nada.
    let second = pk(&pool, R2).await;
    let error = validation::validate(&pool, second, accept()).await.unwrap_err().to_string();
    assert!(error.contains("supera lo vendido") && error.contains("quedan 4"), "{error}");
    assert_eq!(stock(&pool, gom).await, 96);
    // «Aceptar sin venta» no levanta el tope.
    assert!(validation::validate(&pool, second, accept_without_sale("a la fuerza")).await.is_err());

    // Ajustando a 4 sí pasa; después no queda nada.
    let items = service::get(&pool, second).await.unwrap().items.0;
    let adjusted = ValidateDto {
        decision: "adjusted".into(),
        items: vec![validation::ItemQty { item_id: items[0].id.unwrap(), accepted_qty: 4, accepted_qty_milli: None, discard: false }],
        note: Some("Solo quedaban 4".into()),
        ..Default::default()
    };
    assert_eq!(validation::validate(&pool, second, adjusted).await.unwrap().validation_status, "adjusted");
    assert_eq!(stock(&pool, gom).await, 100);
    let third = validation::validate(&pool, pk(&pool, R3).await, accept()).await.unwrap_err().to_string();
    assert!(third.contains("quedan 0"), "{third}");

    // Rechazar siempre se puede.
    let rejected = ValidateDto { decision: "rejected".into(), note: Some("No la recibimos".into()), ..Default::default() };
    assert_eq!(validation::validate(&pool, pk(&pool, R3).await, rejected).await.unwrap().validation_status, "rejected");
}

#[sqlx::test(migrations = "./migrations")]
async fn a_product_that_is_not_in_the_sale_needs_explicit_confirmation(pool: PgPool) {
    let _ = seed(&pool).await;
    let lines = vec![(OTHER, "Chocolatina", 2)];
    import_workday_sales(
        &pool,
        workday("exp-1", vec![sale("sale-shift-w1-1-118", 118)], vec![report(R1, "damaged", &lines, Some(118))]),
    )
    .await
    .unwrap();
    let report = get(&pool, R1).await;
    assert_eq!((report.sale_link.as_str(), report.items.0[0].sold_qty), ("linked", Some(0)));
    let error = validation::validate(&pool, report.id, accept()).await.unwrap_err().to_string();
    assert!(error.contains("no figura en la venta"), "{error}");
    let done = validation::validate(&pool, report.id, accept_without_sale("Venta anterior al celular")).await.unwrap();
    assert_eq!(done.validation_status, "accepted");
}

#[sqlx::test(migrations = "./migrations")]
async fn regret_is_accepted_linked_and_published_with_its_sale(pool: PgPool) {
    let gom = seed(&pool).await;
    let outcome = import_workday_sales(
        &pool,
        workday("exp-1", vec![sale("sale-shift-w1-1-118", 118)], vec![report(R1, "regret", &gomitas(2), Some(118))]),
    )
    .await
    .unwrap();
    assert_eq!(outcome.return_reports.rejected, vec![]);
    let regret = get(&pool, R1).await;
    assert_eq!((regret.kind.as_str(), regret.reason_code.as_str(), regret.sale_link.as_str()), ("regret", "regret", "linked"));
    let filtered = service::list(&pool, ReportFilter { kind: Some("regret".into()), sale_link: Some("linked".into()), ..Default::default() })
        .await
        .unwrap();
    assert_eq!(filtered.total, 1);

    validation::validate(&pool, regret.id, accept()).await.unwrap();
    assert_eq!(stock(&pool, gom).await, 92);

    let published = return_validations(&pool, "w1", chrono::Utc::now()).await.unwrap();
    let entry = published.iter().find(|v| v.report_id == R1).unwrap();
    assert_eq!((entry.status.as_str(), entry.sale_local_id, entry.link.as_deref()), ("accepted", Some(118), Some("linked")));
    let json = serde_json::to_value(entry).unwrap();
    assert_eq!(json["saleLocalId"], 118);
    assert_eq!(json["link"], "linked");
    assert!(json.get("moneyReturned").is_none() && json.get("origin").is_none());
}

#[sqlx::test(migrations = "./migrations")]
async fn an_old_report_without_attribution_fields_behaves_exactly_as_before(pool: PgPool) {
    let gom = seed(&pool).await;
    // Sin saleLocalId/kind: ni vinculación, ni tope, ni confirmación; y el JSON publicado no gana campos.
    let mut old = report(R1, "damaged", &gomitas(30), None);
    old.as_object_mut().unwrap().remove("kind");
    import_workday_sales(&pool, workday("exp-1", vec![], vec![old])).await.unwrap();
    let stored = get(&pool, R1).await;
    assert_eq!((stored.kind.as_str(), stored.sale_link.as_str(), stored.sale_id, stored.sale_local_id), ("return", "none", None, None));
    let done = validation::validate(&pool, stored.id, accept()).await.unwrap();
    assert_eq!(done.validation_status, "accepted");
    assert_eq!(stock(&pool, gom).await, 130, "sin venta no hay tope");

    let published = return_validations(&pool, "w1", chrono::Utc::now()).await.unwrap();
    let json = serde_json::to_value(published.iter().find(|v| v.report_id == R1).unwrap()).unwrap();
    for key in ["saleLocalId", "link", "moneyReturned", "origin"] {
        assert!(json.get(key).is_none(), "{key} no debe aparecer en un informe viejo: {json}");
    }
    assert_eq!(json["status"], "accepted");
    assert_eq!(json["acceptedQty"], 30);
}

#[sqlx::test(migrations = "./migrations")]
async fn reimporting_is_idempotent(pool: PgPool) {
    let gom = seed(&pool).await;
    let file = workday("exp-1", vec![sale("sale-shift-w1-1-118", 118)], vec![report(R1, "damaged", &gomitas(4), Some(118))]);
    import_workday_sales(&pool, file.clone()).await.unwrap();
    validation::validate(&pool, pk(&pool, R1).await, accept()).await.unwrap();
    assert_eq!(stock(&pool, gom).await, 94);

    // La misma jornada otra vez, y el mismo informe dentro de otra jornada.
    import_workday_sales(&pool, file).await.unwrap();
    let again = import_workday_sales(&pool, workday("exp-2", vec![], vec![report(R1, "damaged", &gomitas(4), Some(118))]))
        .await
        .unwrap();
    assert_eq!((again.return_reports.stored, again.return_reports.duplicates), (0, 1));
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM seller_return_reports").fetch_one(&pool).await.unwrap();
    assert_eq!(count, 1);
    let after = get(&pool, R1).await;
    assert_eq!((after.sale_link.as_str(), after.validation_status.as_str()), ("linked", "accepted"));
    assert_eq!(stock(&pool, gom).await, 94, "ni la venta ni la devolución se repiten");
}

#[sqlx::test(migrations = "./migrations")]
async fn money_return_does_not_restock_twice(pool: PgPool) {
    let gom = seed(&pool).await;
    import_workday_sales(
        &pool,
        workday("exp-1", vec![sale("sale-shift-w1-1-118", 118)], vec![
            report(R1, "damaged", &gomitas(4), Some(118)),
            report(R2, "damaged", &gomitas(1), Some(118)),
        ]),
    )
    .await
    .unwrap();
    let id = pk(&pool, R1).await;
    // Sin validar no hay dinero que devolver.
    assert!(money::return_money(&pool, id, MoneyReturnDto::default()).await.is_err());
    validation::validate(&pool, id, accept()).await.unwrap();
    assert_eq!(stock(&pool, gom).await, 94);

    let detail = money::return_money(&pool, id, MoneyReturnDto { performed_by: Some("andres".into()), ..Default::default() })
        .await
        .unwrap();
    assert_eq!((detail.header.total_units, detail.header.status.as_str()), (4, "confirmed"));
    assert_eq!(detail.header.total_value, 4 * PRICE);
    assert_eq!(stock(&pool, gom).await, 94, "el stock ya subió al validar: no se repone otra vez");
    let (from_report, source): (bool, Option<i64>) =
        sqlx::query_as("SELECT stock_from_report, source_report_id FROM sale_returns WHERE id = $1")
            .bind(detail.header.id)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!((from_report, source), (true, Some(id)));
    let report = service::get(&pool, id).await.unwrap();
    assert_eq!((report.sale_return_id, report.money_returned), (Some(detail.header.id), true));

    // Doble clic: la misma devolución, sin duplicar nada.
    let again = money::return_money(&pool, id, MoneyReturnDto::default()).await.unwrap();
    assert_eq!(again.header.id, detail.header.id);
    let returns: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sale_returns").fetch_one(&pool).await.unwrap();
    assert_eq!(returns, 1);

    // La devolución de dinero del informe no cuenta dos veces contra el tope: quedan 6 (10 − 4).
    let second = pk(&pool, R2).await;
    validation::validate(&pool, second, accept()).await.unwrap();
    assert_eq!(stock(&pool, gom).await, 95);

    // Se publica al celular.
    let published = return_validations(&pool, "w1", chrono::Utc::now()).await.unwrap();
    let entry = published.iter().find(|v| v.report_id == R1).unwrap();
    assert_eq!(entry.money_returned, Some(true));

    // Anular el dinero no baja un stock que no subió por esa devolución.
    returns_service::void_return(&pool, detail.header.id, VoidReturnDto { reason: "Error".into(), performed_by: None })
        .await
        .unwrap();
    assert_eq!(stock(&pool, gom).await, 95);
    assert_eq!(service::get(&pool, id).await.unwrap().sale_return_id, None);
}

#[sqlx::test(migrations = "./migrations")]
async fn money_returns_outside_reports_count_against_the_cap(pool: PgPool) {
    let gom = seed(&pool).await;
    import_workday_sales(
        &pool,
        workday("exp-1", vec![sale("sale-shift-w1-1-118", 118)], vec![report(R1, "damaged", &gomitas(5), Some(118))]),
    )
    .await
    .unwrap();
    // Devolución de dinero hecha a mano (no viene de un informe): 8 de 10 unidades.
    let item_id: i32 = sqlx::query_scalar("SELECT id FROM sale_items WHERE sale_id = $1")
        .bind(sale_pk(&pool, 118).await)
        .fetch_one(&pool)
        .await
        .unwrap();
    returns_service::create_return(
        &pool,
        pos_lib::modules::returns::dto::CreateReturnDto {
            idempotency_key: uuid::Uuid::new_v4(),
            sale_id: sale_pk(&pool, 118).await,
            route_id: None,
            deliverer_id: None,
            deliverer_name: None,
            return_date: chrono::Utc::now().date_naive(),
            reason_code: pos_lib::modules::returns::models::ReturnReason::Damaged,
            reason_note: None,
            items: vec![pos_lib::modules::returns::dto::ReturnItemDto {
                sale_item_id: item_id,
                quantity: 8,
                quantity_milli: None,
                destination: pos_lib::modules::returns::models::ReturnDestination::Restock,
            }],
            created_by: Some("andres".into()),
        },
    )
    .await
    .unwrap();
    assert_eq!(stock(&pool, gom).await, 98);
    let error = validation::validate(&pool, pk(&pool, R1).await, accept()).await.unwrap_err().to_string();
    assert!(error.contains("quedan 2"), "{error}");
}

#[sqlx::test(migrations = "./migrations")]
async fn reports_rejected_on_import_reach_the_phone(pool: PgPool) {
    seed(&pool).await;
    // Motivo inventado: el PC lo rechaza al importar, pero la jornada entra.
    let bad = report(R3, "motivo_raro", &gomitas(1), None);
    let good = report(R1, "damaged", &gomitas(1), None);
    let outcome = import_workday_sales(&pool, workday("exp-1", vec![], vec![bad, good])).await.unwrap();
    assert_eq!(outcome.return_reports.rejected.len(), 1);

    let published = return_validations(&pool, "w1", chrono::Utc::now()).await.unwrap();
    let rejected = published.iter().find(|v| v.report_id == R3).expect("el celular debe enterarse del rechazo");
    assert_eq!((rejected.status.as_str(), rejected.accepted_qty), ("rejected", Some(0)));
    assert_eq!(rejected.origin.as_deref(), Some("import"));
    assert!(rejected.note.as_deref().unwrap().contains("motivo"), "{:?}", rejected.note);
    // El informe bueno sigue por validar: todavía no se publica nada sobre él.
    assert!(published.iter().all(|v| v.report_id != R1));
    // Otro trabajador no ve el rechazo.
    assert!(return_validations(&pool, "w2", chrono::Utc::now()).await.unwrap().is_empty());
}

fn manual_return(sale_id: i32, item_id: i32, quantity: i32) -> pos_lib::modules::returns::dto::CreateReturnDto {
    pos_lib::modules::returns::dto::CreateReturnDto {
        idempotency_key: uuid::Uuid::new_v4(),
        sale_id,
        route_id: None,
        deliverer_id: None,
        deliverer_name: None,
        return_date: chrono::Utc::now().date_naive(),
        reason_code: pos_lib::modules::returns::models::ReturnReason::Damaged,
        reason_note: None,
        items: vec![pos_lib::modules::returns::dto::ReturnItemDto {
            sale_item_id: item_id,
            quantity,
            quantity_milli: None,
            destination: pos_lib::modules::returns::models::ReturnDestination::Restock,
        }],
        created_by: Some("andres".into()),
    }
}

async fn item_of(pool: &PgPool, sale_id: i32) -> i32 {
    sqlx::query_scalar("SELECT id FROM sale_items WHERE sale_id = $1").bind(sale_id).fetch_one(pool).await.unwrap()
}

#[sqlx::test(migrations = "./migrations")]
async fn a_manual_return_cannot_restock_what_a_report_already_restocked(pool: PgPool) {
    let gom = seed(&pool).await;
    import_workday_sales(
        &pool,
        workday("exp-1", vec![sale("sale-shift-w1-1-118", 118)], vec![report(R1, "damaged", &gomitas(7), Some(118))]),
    )
    .await
    .unwrap();
    validation::validate(&pool, pk(&pool, R1).await, accept()).await.unwrap();
    assert_eq!(stock(&pool, gom).await, 97);
    let sale_id = sale_pk(&pool, 118).await;
    let item = item_of(&pool, sale_id).await;
    let error = returns_service::create_return(&pool, manual_return(sale_id, item, 4)).await.unwrap_err().to_string();
    assert!(error.contains("ya volvió"), "{error}");
    assert_eq!(stock(&pool, gom).await, 97);
    // Lo que no estaba en el informe sí se puede devolver a mano.
    returns_service::create_return(&pool, manual_return(sale_id, item, 3)).await.unwrap();
    assert_eq!(stock(&pool, gom).await, 100);
}

#[sqlx::test(migrations = "./migrations")]
async fn discarded_goods_never_go_back_to_stock(pool: PgPool) {
    let gom = seed(&pool).await;
    import_workday_sales(
        &pool,
        workday("exp-1", vec![sale("sale-shift-w1-1-118", 118)], vec![report(R1, "damaged", &gomitas(4), Some(118))]),
    )
    .await
    .unwrap();
    let id = pk(&pool, R1).await;
    let items = service::get(&pool, id).await.unwrap().items.0;
    let dto = ValidateDto {
        items: vec![validation::ItemQty { item_id: items[0].id.unwrap(), accepted_qty: 4, accepted_qty_milli: None, discard: true }],
        ..accept()
    };
    validation::validate(&pool, id, dto).await.unwrap();
    assert_eq!(stock(&pool, gom).await, 90);
    money::return_money(&pool, id, MoneyReturnDto::default()).await.unwrap();
    assert_eq!(stock(&pool, gom).await, 90, "devolver el dinero tampoco repone lo dañado");
}

#[sqlx::test(migrations = "./migrations")]
async fn returning_goods_sold_on_credit_lowers_the_debt_and_voiding_restores_it(pool: PgPool) {
    seed(&pool).await;
    let mut credit_sale = sale("sale-shift-w1-1-118", 118);
    credit_sale["payments"] = json!([{ "method": "cash", "amount": TOTAL - 600_000 }]);
    let mut file = workday("exp-1", vec![credit_sale], vec![]);
    file["creditSales"] = json!([{ "id": "c-1", "saleId": "sale-shift-w1-1-118", "storeId": "TDA:5",
        "storeName": "Tienda La Esquina", "date": "2026-12-22", "amount": 600_000 }]);
    import_workday_sales(&pool, file).await.unwrap();
    let debt = || async {
        sqlx::query_as::<_, (i64, i64)>("SELECT total, returned FROM fiados").fetch_one(&pool).await.unwrap()
    };
    let sale_id = sale_pk(&pool, 118).await;
    let item = item_of(&pool, sale_id).await;

    let first = returns_service::create_return(&pool, manual_return(sale_id, item, 4)).await.unwrap();
    assert_eq!(debt().await, (600_000, 400_000));
    // La segunda devolución supera lo que se debe: la deuda queda en cero, no en negativo.
    returns_service::create_return(&pool, manual_return(sale_id, item, 4)).await.unwrap();
    assert_eq!(debt().await, (600_000, 600_000));
    returns_service::void_return(&pool, first.header.id, VoidReturnDto { reason: "Error".into(), performed_by: None })
        .await
        .unwrap();
    assert_eq!(debt().await, (600_000, 200_000));
}
