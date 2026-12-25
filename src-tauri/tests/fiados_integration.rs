//! Fiados: alta, abonos, anulaciones y la importación idempotente desde la jornada del celular.

use chrono::NaiveDate;
use pos_lib::modules::fiados::service::{
    self, CreateFiadoDto, FiadoFilter, PaymentDto, VoidDto,
};
use pos_lib::modules::sales::workday_import::import_workday_sales;
use serde_json::{json, Value};
use sqlx::PgPool;

fn today() -> NaiveDate {
    NaiveDate::from_ymd_opt(2026, 12, 22).unwrap()
}

fn day(d: u32) -> NaiveDate {
    NaiveDate::from_ymd_opt(2026, 12, d).unwrap()
}

async fn customer(pool: &PgPool, name: &str, address: &str) -> i32 {
    sqlx::query_scalar("INSERT INTO customers (name, address) VALUES ($1, $2) RETURNING id")
        .bind(name)
        .bind(address)
        .fetch_one(pool)
        .await
        .unwrap()
}

fn filter(status: Option<&str>) -> FiadoFilter {
    FiadoFilter {
        today: today(),
        status: status.map(str::to_string),
        search: None,
        worker_id: None,
        customer_id: None,
    }
}

async fn make(pool: &PgPool, customer_id: i32, amount: i64, due: Option<NaiveDate>) -> i64 {
    service::create(
        pool,
        CreateFiadoDto {
            customer_id,
            amount,
            credit_date: day(1),
            due_date: due,
            worker_id: None,
            note: None,
            performed_by: Some("andres".into()),
        },
        today(),
    )
    .await
    .unwrap()
}

fn pay(amount: i64) -> PaymentDto {
    PaymentDto { amount, method: None, note: None, performed_by: Some("andres".into()), idempotency_key: None }
}

#[sqlx::test(migrations = "./migrations")]
async fn payments_reduce_the_balance_and_never_exceed_it(pool: PgPool) {
    let c = customer(&pool, "Tienda Sol", "Calle 1, Soacha").await;
    let id = make(&pool, c, 100_000, Some(day(10))).await;
    service::register_payment(&pool, id, pay(40_000)).await.unwrap();
    let detail = service::get(&pool, id, today()).await.unwrap();
    assert_eq!((detail.fiado.paid, detail.fiado.balance), (40_000, 60_000));
    assert_eq!(detail.fiado.status, "overdue");
    assert_eq!(detail.fiado.days_overdue, 12);

    let error = service::register_payment(&pool, id, pay(60_001)).await.unwrap_err().to_string();
    assert!(error.contains("supera el saldo"), "{error}");
    // El candado de la base también lo impide si alguien se salta el servicio.
    let direct = sqlx::query(
        "INSERT INTO fiado_payments (fiado_id, amount, paid_at) VALUES ($1, 60001, NOW())",
    )
    .bind(id)
    .execute(&pool)
    .await;
    assert!(direct.is_err());

    service::register_payment(&pool, id, pay(60_000)).await.unwrap();
    let paid = service::get(&pool, id, today()).await.unwrap();
    assert_eq!(paid.fiado.status, "paid");
    assert_eq!(service::list(&pool, filter(Some("pending"))).await.unwrap().data.len(), 0);
    assert_eq!(service::list(&pool, filter(Some("paid"))).await.unwrap().data.len(), 1);
}

#[sqlx::test(migrations = "./migrations")]
async fn voiding_a_payment_restores_the_balance_and_a_fiado_needs_no_active_payments(pool: PgPool) {
    let c = customer(&pool, "Tienda Luna", "Calle 2").await;
    let id = make(&pool, c, 50_000, None).await;
    let payment = service::register_payment(&pool, id, pay(50_000)).await.unwrap();
    let blocked = service::void(&pool, id, VoidDto { reason: "error".into(), performed_by: None })
        .await
        .unwrap_err()
        .to_string();
    assert!(blocked.contains("Anula primero"), "{blocked}");
    let empty = service::void_payment(&pool, payment, VoidDto { reason: " ".into(), performed_by: None }).await;
    assert!(empty.is_err());
    service::void_payment(&pool, payment, VoidDto { reason: "Se equivocó".into(), performed_by: None })
        .await
        .unwrap();
    assert_eq!(service::get(&pool, id, today()).await.unwrap().fiado.balance, 50_000);
    service::void(&pool, id, VoidDto { reason: "Duplicado".into(), performed_by: None }).await.unwrap();
    assert_eq!(service::get(&pool, id, today()).await.unwrap().fiado.status, "voided");
    assert!(service::register_payment(&pool, id, pay(1)).await.is_err());
    let audits: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM audit_events WHERE action LIKE 'fiado.%'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(audits, 4); // alta, abono, abono anulado, fiado anulado
}

#[sqlx::test(migrations = "./migrations")]
async fn validation_rules(pool: PgPool) {
    let c = customer(&pool, "Tienda", "x").await;
    for amount in [0, -5, 2_000_000_000_000] {
        let result = service::create(
            &pool,
            CreateFiadoDto { customer_id: c, amount, credit_date: day(1), due_date: None, worker_id: None, note: None, performed_by: None },
            today(),
        )
        .await;
        assert!(result.is_err(), "{amount}");
    }
    let early = service::create(
        &pool,
        CreateFiadoDto { customer_id: c, amount: 5, credit_date: day(5), due_date: Some(day(4)), worker_id: None, note: None, performed_by: None },
        today(),
    )
    .await;
    assert!(early.is_err());
    let html = service::create(
        &pool,
        CreateFiadoDto { customer_id: c, amount: 5, credit_date: day(5), due_date: None, worker_id: None, note: Some("<b>".into()), performed_by: None },
        today(),
    )
    .await;
    assert!(html.is_err());
    let ghost = service::create(
        &pool,
        CreateFiadoDto { customer_id: 9999, amount: 5, credit_date: day(5), due_date: None, worker_id: None, note: None, performed_by: None },
        today(),
    )
    .await;
    assert!(ghost.is_err());
}

// ───────────────────── Importación desde la jornada ─────────────────────

fn workday() -> Value {
    json!({
        "schema_version": 1,
        "export_id": "exp-fia-1",
        "exported_at": "2026-12-22T18:00:00-05:00",
        "source": { "application": "CashFlow-POS", "device_id": "movil-w1" },
        "worker": { "id": "w1", "name": "Andrés Rojas" },
        "route": null,
        "shift": {
            "id": "shift-w1-1", "opened_at": "2026-12-22T09:00:00-05:00",
            "closed_at": "2026-12-22T17:00:00-05:00", "timezone": "America/Bogota",
            "start_location": null, "end_location": null, "breaks": []
        },
        "cash": null, "customers_registered": [], "visits": [], "sales": []
    })
}

fn credit(id: &str, store: &str, amount: i64) -> Value {
    json!({ "id": id, "saleId": "sale-1", "storeId": store, "storeName": "Tienda La Esquina",
            "date": "2026-12-20", "dueDate": "2026-12-27", "amount": amount, "note": "Pagan el viernes" })
}

fn payment(id: &str, credit_id: &str, amount: i64) -> Value {
    json!({ "id": id, "creditId": credit_id, "amount": amount, "method": "cash",
            "paidAt": "2026-12-21T10:00:00-05:00" })
}

async fn count(pool: &PgPool, table: &str) -> i64 {
    sqlx::query_scalar(&format!("SELECT COUNT(*) FROM {table}")).fetch_one(pool).await.unwrap()
}

#[sqlx::test(migrations = "./migrations")]
async fn an_old_workday_without_credit_fields_imports_as_always(pool: PgPool) {
    let report = import_workday_sales(&pool, workday()).await.unwrap();
    assert_eq!(report.credit.credits.received, 0);
    assert_eq!(count(&pool, "fiados").await, 0);
}

#[sqlx::test(migrations = "./migrations")]
async fn credits_and_payments_import_once_and_link_to_the_customer(pool: PgPool) {
    let c = customer(&pool, "La Esquina", "Calle 5, Soacha").await;
    let mut file = workday();
    file["creditSales"] = json!([credit("c-1", &format!("TDA:{c}"), 80_000), credit("c-2", "local:99", 10_000)]);
    file["creditPayments"] = json!([payment("p-1", "c-1", 30_000)]);
    let first = import_workday_sales(&pool, file.clone()).await.unwrap().credit;
    assert_eq!((first.credits.stored, first.payments.stored), (2, 1), "{first:?}");
    assert!(first.rejected.is_empty());

    // Misma jornada: no duplica.
    let again = import_workday_sales(&pool, file).await.unwrap();
    assert!(again.replayed);
    assert_eq!((count(&pool, "fiados").await, count(&pool, "fiado_payments").await), (2, 1));

    // Otra jornada que repite ids: duplicados; un abono nuevo del fiado anterior sí entra.
    let mut next = workday();
    next["export_id"] = json!("exp-fia-2");
    next["creditSales"] = json!([credit("c-1", &format!("TDA:{c}"), 80_000)]);
    next["creditPayments"] = json!([payment("p-1", "c-1", 30_000), payment("p-2", "c-1", 20_000)]);
    let outcome = import_workday_sales(&pool, next).await.unwrap().credit;
    assert_eq!((outcome.credits.duplicates, outcome.payments.duplicates, outcome.payments.stored), (1, 1, 1));

    let linked = service::list(&pool, filter(Some("pending"))).await.unwrap();
    let row = linked.data.iter().find(|r| r.customer_id == Some(c)).unwrap();
    assert_eq!((row.paid, row.balance, row.origin.as_str()), (50_000, 30_000, "movil"));
    assert_eq!(row.worker_name.as_deref(), Some("Andrés Rojas"));
    // La tienda sin vincular queda con su nombre del celular.
    assert!(linked.data.iter().any(|r| r.customer_id.is_none() && r.store_name == "Tienda La Esquina"));
}

#[sqlx::test(migrations = "./migrations")]
async fn invalid_credit_items_are_rejected_without_blocking_the_workday(pool: PgPool) {
    let mut file = workday();
    let mut bad_date = credit("c-3", "TDA:1", 5);
    bad_date["dueDate"] = json!("2026-12-01");
    file["creditSales"] = json!([
        credit("c-1", "local:1", 50_000),
        credit("c-2", "local:1", 0),
        bad_date,
        json!({ "id": "c-4", "storeName": "<script>", "date": "2026-12-20", "amount": 5 }),
        json!("basura"),
    ]);
    file["creditPayments"] = json!([
        payment("p-1", "c-1", 60_000),   // supera el saldo
        payment("p-2", "no-existe", 10), // fiado desconocido
        payment("p-3", "c-1", 50_000),   // exacto: cierra el fiado
    ]);
    let outcome = import_workday_sales(&pool, file.clone()).await.unwrap().credit;
    // c-3 (vencimiento anterior, D-03) y c-4 (texto con «<», D-01) ya NO se rechazan: se guardan saneados / sin
    // vencimiento. Se rechazan c-2 (monto 0), «basura», p-1 (supera el saldo) y p-2 (fiado desconocido).
    assert_eq!((outcome.credits.received, outcome.credits.stored), (5, 3));
    assert_eq!((outcome.payments.received, outcome.payments.stored), (3, 1));
    assert_eq!(outcome.rejected.len(), 4, "{:?}", outcome.rejected);
    assert_eq!(outcome.warnings.len(), 1, "{:?}", outcome.warnings);
    assert_eq!(count(&pool, "fiado_import_rejections").await, 4);
    import_workday_sales(&pool, file).await.unwrap();
    assert_eq!(count(&pool, "fiado_import_rejections").await, 4);

    // Un campo que no es lista tampoco frena la jornada.
    let mut broken = workday();
    broken["export_id"] = json!("exp-fia-9");
    broken["creditSales"] = json!({ "no": "lista" });
    let outcome = import_workday_sales(&pool, broken).await.unwrap().credit;
    assert_eq!(outcome.rejected.len(), 1);
}

#[sqlx::test(migrations = "./migrations")]
async fn a_sale_split_between_paid_and_credit_imports_and_its_fiado_reaches_the_pc(pool: PgPool) {
    // Los ids no se suponen: la secuencia puede venir avanzada por las migraciones.
    let category: i32 = sqlx::query_scalar("INSERT INTO categories (name) VALUES ('c') RETURNING id")
        .fetch_one(&pool).await.unwrap();
    let product: i32 = sqlx::query_scalar("INSERT INTO products (category_id, name) VALUES ($1, 'Gomitas') RETURNING id")
        .bind(category).fetch_one(&pool).await.unwrap();
    sqlx::query("INSERT INTO product_variants (product_id, attributes, barcode, price, stock) VALUES ($1, '{}'::jsonb, '7700001', 15000000, 10)")
        .bind(product).execute(&pool).await.unwrap();
    let sale = |id: &str, payments: Value| json!({
        "id": id, "invoice": format!("F-{id}"), "created_at": "2026-12-22T10:00:00-05:00",
        "customer_key": null, "observations": null, "status": "completed",
        "subtotal": 15000000, "discount": 0, "tax": 0, "total": 15000000,
        "items": [{ "barcode": "7700001", "quantity": 1, "unit_price": 15000000, "discount": 0, "tax": 0, "subtotal": 15000000 }],
        "payments": payments
    });
    let mut file = workday();
    file["sales"] = json!([
        sale("s-1", json!([{ "method": "cash", "amount": 10000000 }])),
        sale("s-2", json!([])),
        sale("s-3", json!([{ "method": "cash", "amount": 10000000 }])),
    ]);
    file["creditSales"] = json!([
        { "id": "c-1", "saleId": "s-1", "storeName": "La Esquina", "date": "2026-12-22", "amount": 5000000 },
        { "id": "c-2", "saleId": "s-2", "storeName": "La Esquina", "date": "2026-12-22", "amount": 15000000 },
    ]);
    let report = import_workday_sales(&pool, file).await.unwrap();
    // s-3 trae 100 pagados y ningún fiado: sigue sin cuadrar y se rechaza como siempre.
    assert_eq!(report.imported.len(), 2, "{:?}", report.rejected);
    assert_eq!(report.rejected.len(), 1);
    assert_eq!(report.credit.credits.stored, 2);
    let open = service::list(&pool, filter(Some("pending"))).await.unwrap();
    assert_eq!(open.data.iter().map(|r| r.balance).sum::<i64>(), 20_000_000);
}
