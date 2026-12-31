//! Validación de devoluciones declaradas por el vendedor: el stock solo vuelve al validar.

use pos_lib::modules::agenda::publish::return_validations;
use pos_lib::modules::sales::workday_import::import_workday_sales;
use pos_lib::modules::seller_reports::service::{self, ReportFilter, ResolveDto};
use pos_lib::modules::seller_reports::validation::{self, ItemQty, SummaryFilter, ValidateDto};
use serde_json::{json, Value};
use sqlx::PgPool;

const R1: &str = "6f1c0c3e-8a0e-4c47-9b57-2f3f3f7a1a11";
const R2: &str = "6f1c0c3e-8a0e-4c47-9b57-2f3f3f7a1a22";

async fn variant(pool: &PgPool, name: &str, barcode: &str, price: i64, stock: i32) -> i32 {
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
    .bind(price)
    .bind(stock)
    .fetch_one(pool)
    .await
    .unwrap()
}

async fn stock(pool: &PgPool, variant: i32) -> i32 {
    sqlx::query_scalar("SELECT stock FROM product_variants WHERE id = $1").bind(variant).fetch_one(pool).await.unwrap()
}

fn workday(reports: Vec<Value>) -> Value {
    json!({
        "schema_version": 1, "export_id": "exp-val-1", "exported_at": "2026-12-22T18:00:00-05:00",
        "source": { "application": "CashFlow-POS", "device_id": "movil-w1" },
        "worker": { "id": "w1", "name": "Andrés Rojas" }, "route": null,
        "shift": { "id": "shift-1", "opened_at": "2026-12-22T09:00:00-05:00",
                   "closed_at": "2026-12-22T17:00:00-05:00", "timezone": "America/Bogota",
                   "start_location": null, "end_location": null, "breaks": [] },
        "cash": null, "customers_registered": [], "visits": [], "sales": [],
        "returnReports": reports
    })
}

fn report(id: &str, items: Vec<Value>) -> Value {
    json!({ "id": id, "createdAt": "2026-12-22T10:00:00-05:00", "reportDate": "2026-12-22",
            "storeId": "TDA:5", "storeName": "Tienda La Esquina", "reason": "damaged",
            "note": "Llegaron rotas", "items": items })
}

fn item(code: &str, name: &str, quantity: i32) -> Value {
    json!({ "productId": code, "name": name, "quantity": quantity })
}

async fn first_id(pool: &PgPool, report_id: &str) -> i64 {
    sqlx::query_scalar("SELECT id FROM seller_return_reports WHERE report_id = $1::uuid")
        .bind(report_id)
        .fetch_one(pool)
        .await
        .unwrap()
}

fn dto(decision: &str, items: Vec<ItemQty>, note: Option<&str>) -> ValidateDto {
    ValidateDto { decision: decision.into(), items, note: note.map(str::to_string), performed_by: Some("andres".into()), ..Default::default() }
}

#[sqlx::test(migrations = "./migrations")]
async fn declaring_does_not_move_stock_and_accepting_does(pool: PgPool) {
    let gomitas = variant(&pool, "Gomitas 80 g", "7700000000043", 150_000, 10).await;
    import_workday_sales(&pool, workday(vec![report(R1, vec![item("7700000000043", "Gomitas 80 g", 3)])]))
        .await
        .unwrap();
    assert_eq!(stock(&pool, gomitas).await, 10, "declarar no repone");
    let id = first_id(&pool, R1).await;
    let pending = service::list(&pool, ReportFilter { validation: Some("por_validar".into()), ..Default::default() }).await.unwrap();
    assert_eq!((pending.total, pending.pending_total), (1, 1));
    assert_eq!(pending.data[0].items.0[0].variant_id, Some(gomitas));

    let done = validation::validate(&pool, id, dto("accepted", vec![], None)).await.unwrap();
    assert_eq!((done.validation_status.as_str(), done.status.as_str(), done.stock_applied), ("accepted", "atendido", true));
    assert_eq!(stock(&pool, gomitas).await, 13);
    assert_eq!(done.items.0[0].accepted_qty, Some(3));

    // Segunda validación: no repone dos veces.
    let again = validation::validate(&pool, id, dto("accepted", vec![], None)).await.unwrap_err().to_string();
    assert!(again.contains("ya fue"), "{again}");
    assert_eq!(stock(&pool, gomitas).await, 13);
    let kardex: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM inventory_movements WHERE variant_id = $1 AND movement_type = 'manual_in'")
        .bind(gomitas).fetch_one(&pool).await.unwrap();
    assert_eq!(kardex, 1);
    let audits: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM audit_events WHERE action = 'seller_return_report.validated.accepted'")
        .fetch_one(&pool).await.unwrap();
    assert_eq!(audits, 1);
    assert_eq!(service::pending_count(&pool).await.unwrap(), 0);
}

#[sqlx::test(migrations = "./migrations")]
async fn adjusting_and_rejecting(pool: PgPool) {
    let a = variant(&pool, "Chocolate", "111", 100_000, 0).await;
    let b = variant(&pool, "Galletas", "222", 50_000, 5).await;
    import_workday_sales(&pool, workday(vec![
        report(R1, vec![item("111", "Chocolate", 4), item("222", "Galletas", 2)]),
        report(R2, vec![item("222", "Galletas", 6)]),
    ])).await.unwrap();
    let (r1, r2) = (first_id(&pool, R1).await, first_id(&pool, R2).await);
    let items = service::get(&pool, r1).await.unwrap().items.0;

    // Ajustar exige nota, un cambio real y cantidades dentro de lo declarado.
    let qty = |c: i32, g: i32| vec![ItemQty { item_id: items[0].id.unwrap(), accepted_qty: c, accepted_qty_milli: None, discard: false }, ItemQty { item_id: items[1].id.unwrap(), accepted_qty: g, accepted_qty_milli: None, discard: false }];
    assert!(validation::validate(&pool, r1, dto("adjusted", qty(2, 2), None)).await.is_err());
    assert!(validation::validate(&pool, r1, dto("adjusted", qty(4, 2), Some("igual"))).await.is_err());
    assert!(validation::validate(&pool, r1, dto("adjusted", qty(5, 2), Some("de más"))).await.is_err());
    assert!(validation::validate(&pool, r1, dto("adjusted", qty(0, 0), Some("nada"))).await.is_err());
    assert_eq!((stock(&pool, a).await, stock(&pool, b).await), (0, 5), "nada se aplicó a medias");

    let adjusted = validation::validate(&pool, r1, dto("adjusted", qty(2, 0), Some("Dos llegaron en mal estado"))).await.unwrap();
    assert_eq!(adjusted.validation_status, "adjusted");
    assert_eq!((stock(&pool, a).await, stock(&pool, b).await), (2, 5));

    // Rechazar exige motivo y no repone.
    assert!(validation::validate(&pool, r2, dto("rejected", vec![], None)).await.is_err());
    let rejected = validation::validate(&pool, r2, dto("rejected", vec![], Some("No la recibimos"))).await.unwrap();
    assert_eq!((rejected.validation_status.as_str(), rejected.status.as_str(), rejected.stock_applied), ("rejected", "descartado", false));
    assert_eq!(stock(&pool, b).await, 5);

    // Lo que ve el celular.
    let published = return_validations(&pool, "w1", chrono::Utc::now()).await.unwrap();
    assert_eq!(published.len(), 2);
    let adj = published.iter().find(|v| v.report_id == R1).unwrap();
    assert_eq!((adj.status.as_str(), adj.accepted_qty, adj.items.len()), ("adjusted", Some(2), 2));
    let rej = published.iter().find(|v| v.report_id == R2).unwrap();
    assert_eq!((rej.status.as_str(), rej.accepted_qty, rej.note.as_deref()), ("rejected", Some(0), Some("No la recibimos")));
    assert!(return_validations(&pool, "otro", chrono::Utc::now()).await.unwrap().is_empty());
}

#[sqlx::test(migrations = "./migrations")]
async fn an_unknown_product_blocks_acceptance_but_not_a_zero_quantity(pool: PgPool) {
    let known = variant(&pool, "Chocolate", "111", 100_000, 0).await;
    import_workday_sales(&pool, workday(vec![report(R1, vec![item("111", "Chocolate", 1), item("999", "Producto fantasma", 2)])]))
        .await.unwrap();
    let id = first_id(&pool, R1).await;
    let error = validation::validate(&pool, id, dto("accepted", vec![], None)).await.unwrap_err().to_string();
    assert!(error.contains("Producto fantasma"), "{error}");
    assert_eq!(stock(&pool, known).await, 0);
    let items = service::get(&pool, id).await.unwrap().items.0;
    let ghost = items.iter().find(|i| i.name == "Producto fantasma").unwrap().id.unwrap();
    let ok = validation::validate(&pool, id, dto("adjusted", vec![ItemQty { item_id: ghost, accepted_qty: 0, accepted_qty_milli: None, discard: false }], Some("No es nuestro"))).await.unwrap();
    assert_eq!(ok.validation_status, "adjusted");
    assert_eq!(stock(&pool, known).await, 1);
}

#[sqlx::test(migrations = "./migrations")]
async fn the_legacy_resolution_flow_keeps_working_and_does_not_restock(pool: PgPool) {
    let v = variant(&pool, "Chocolate", "111", 100_000, 7).await;
    import_workday_sales(&pool, workday(vec![report(R1, vec![item("111", "Chocolate", 2)]), report(R2, vec![item("111", "Chocolate", 1)])]))
        .await.unwrap();
    let (r1, r2) = (first_id(&pool, R1).await, first_id(&pool, R2).await);
    let attended = service::resolve(&pool, r1, ResolveDto { action: "atendido".into(), note: None, sale_return_id: None, performed_by: None }).await.unwrap();
    assert_eq!((attended.status.as_str(), attended.validation_status.as_str()), ("atendido", "legacy"));
    let discarded = service::resolve(&pool, r2, ResolveDto { action: "descartado".into(), note: Some("falso".into()), sale_return_id: None, performed_by: None }).await.unwrap();
    assert_eq!(discarded.validation_status, "rejected");
    assert_eq!(discarded.items.0[0].accepted_qty, Some(0));
    assert_eq!(stock(&pool, v).await, 7);
    // Un informe ya atendido no se puede validar después.
    assert!(validation::validate(&pool, r1, dto("accepted", vec![], None)).await.is_err());
}

#[sqlx::test(migrations = "./migrations")]
async fn the_returns_summary_splits_pending_from_validated(pool: PgPool) {
    variant(&pool, "Chocolate", "111", 100_000, 0).await;
    variant(&pool, "Galletas", "222", 50_000, 0).await;
    import_workday_sales(&pool, workday(vec![
        report(R1, vec![item("111", "Chocolate", 4)]),
        report(R2, vec![item("222", "Galletas", 2), item("888", "Sin código", 1)]),
    ])).await.unwrap();
    let r1 = first_id(&pool, R1).await;
    validation::validate(&pool, r1, dto("accepted", vec![], None)).await.unwrap();

    let summary = validation::summary(&pool, SummaryFilter::default()).await.unwrap();
    assert_eq!((summary.total.reports, summary.total.declared_units), (2, 7));
    assert_eq!((summary.total.accepted_units, summary.total.pending_units), (4, 3));
    assert_eq!(summary.total.declared_value, 4 * 100_000 + 2 * 50_000);
    assert_eq!((summary.total.accepted_value, summary.total.pending_value), (400_000, 100_000));
    assert_eq!(summary.total.unmapped_units, 1);
    assert_eq!(summary.by_worker.len(), 1);
    assert_eq!(summary.by_product.len(), 3);
    assert_eq!(summary.by_reason[0].key, "damaged");
    let future = validation::summary(&pool, SummaryFilter { date_from: chrono::NaiveDate::from_ymd_opt(2027, 1, 1), date_to: None }).await.unwrap();
    assert_eq!(future.total.reports, 0);
    assert!(validation::summary(&pool, SummaryFilter { date_from: chrono::NaiveDate::from_ymd_opt(2027, 2, 1), date_to: chrono::NaiveDate::from_ymd_opt(2027, 1, 1) }).await.is_err());
}

/// Venta de 3 unidades en el PC y un informe de 2 ya vinculado a ella.
async fn linked_report(pool: &PgPool) -> (i32, i32, i64) {
    use pos_lib::modules::sales::dto::{CreateSaleDto, CreateSaleItemDto, CreateSalePaymentDto};
    let product = variant(pool, "Chocolate", "111", 100_000, 10).await;
    let sale = pos_lib::modules::sales::service::create_sale(
        pool,
        CreateSaleDto {
            customer_id: None,
            items: vec![CreateSaleItemDto { variant_id: product, quantity: 3, discount: None }],
            payments: vec![CreateSalePaymentDto { method: pos_lib::modules::sales::models::PaymentMethod::Cash, amount: 300_000 }],
            discount: None,
            cash_received: Some(300_000),
            notes: None,
            courtesy_reason: None,
            created_by: Some("andres".into()),
            idempotency_key: None,
        },
    )
    .await
    .unwrap()
    .sale
    .id;
    import_workday_sales(pool, workday(vec![report(R1, vec![item("111", "Chocolate", 2)])])).await.unwrap();
    let id = first_id(pool, R1).await;
    sqlx::query("UPDATE seller_return_reports SET sale_link = 'linked', sale_id = $2 WHERE id = $1")
        .bind(id)
        .bind(sale)
        .execute(pool)
        .await
        .unwrap();
    assert_eq!(stock(pool, product).await, 7);
    (product, sale, id)
}

async fn void(pool: &PgPool, sale: i32) {
    use pos_lib::modules::sales::{dto::VoidSaleDto, models::SaleStatus};
    pos_lib::modules::sales::service::void_sale(
        pool,
        sale,
        VoidSaleDto { target_status: SaleStatus::Cancelled, reason: "Error".into(), performed_by: Some("andres".into()) },
    )
    .await
    .unwrap();
}

#[sqlx::test(migrations = "./migrations")]
async fn voiding_after_validating_does_not_restock_twice(pool: PgPool) {
    let (product, sale, id) = linked_report(&pool).await;
    validation::validate(&pool, id, dto("accepted", vec![], None)).await.unwrap();
    assert_eq!(stock(&pool, product).await, 9);
    void(&pool, sale).await;
    assert_eq!(stock(&pool, product).await, 10);
}

#[sqlx::test(migrations = "./migrations")]
async fn validating_after_voiding_is_refused(pool: PgPool) {
    let (product, sale, id) = linked_report(&pool).await;
    void(&pool, sale).await;
    let error = validation::validate(&pool, id, dto("accepted", vec![], None)).await.unwrap_err().to_string();
    assert!(error.contains("anulada"), "{error}");
    assert_eq!(stock(&pool, product).await, 10);
    validation::validate(&pool, id, dto("rejected", vec![], Some("Venta anulada"))).await.unwrap();
}

#[sqlx::test(migrations = "./migrations")]
async fn a_return_created_from_the_report_counts_only_what_came_back_and_voiding_it_reopens(pool: PgPool) {
    use pos_lib::modules::returns::{dto::*, models::{ReturnDestination, ReturnReason}, service as returns};
    let (sale, product, report_id) = linked_report(&pool).await;
    let (item_id, sold): (i32, i32) = sqlx::query_as("SELECT id, quantity FROM sale_items WHERE sale_id = $1")
        .bind(sale).fetch_one(&pool).await.unwrap();
    let declared: i64 = sqlx::query_scalar("SELECT SUM(quantity_milli)::bigint FROM seller_return_report_items WHERE report_pk = $1")
        .bind(report_id).fetch_one(&pool).await.unwrap();
    assert!(declared >= 2000 && sold >= 1, "el informe de prueba declara al menos 2");
    let created = returns::create_return(&pool, CreateReturnDto {
        idempotency_key: uuid::Uuid::new_v4(), sale_id: sale, route_id: None, deliverer_id: None, deliverer_name: None,
        return_date: chrono::Utc::now().date_naive(), reason_code: ReturnReason::Damaged, reason_note: None,
        items: vec![ReturnItemDto { sale_item_id: item_id, quantity: 1, quantity_milli: None, destination: ReturnDestination::Restock }],
        created_by: None,
    }).await.unwrap();
    let before = stock(&pool, product).await;
    service::resolve(&pool, report_id, ResolveDto { action: "atendido".into(), note: None, sale_return_id: Some(created.header.id), performed_by: None }).await.unwrap();
    let state = || async {
        sqlx::query_as::<_, (String, String, Option<i64>)>(
            "SELECT r.status, r.validation_status, (SELECT SUM(i.accepted_qty_milli)::bigint FROM seller_return_report_items i WHERE i.report_pk = r.id)
               FROM seller_return_reports r WHERE r.id = $1").bind(report_id).fetch_one(&pool).await.unwrap()
    };
    assert_eq!(state().await, ("atendido".to_string(), "adjusted".to_string(), Some(1000)));
    returns::void_return(&pool, created.header.id, VoidReturnDto { reason: "error".into(), performed_by: None }).await.unwrap();
    assert_eq!(state().await, ("pendiente".to_string(), "por_validar".to_string(), None));
    assert_eq!(stock(&pool, product).await, before - 1);
}
