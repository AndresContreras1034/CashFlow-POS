//! Cobro simplificado del celular (paso P1): «Pagado» sin método y «Fiado» en el PC.
//!
//! Cubre: informe por método agrupado por (método, `method_source`), fiado en el detalle de la
//! venta, agenda de entregas que resta el fiado activo, y que la jornada vieja queda idéntica.
//! La comisión no se toca: la base sigue siendo `sales.total` (incluye lo fiado).
//! Cada test usa una base temporal con las migraciones del repositorio.

use chrono::NaiveDate;
use pos_lib::modules::{
    agenda::service as agenda,
    reports::{
        dto::{Granularity, RankBy, ReportFilter},
        service as reports,
    },
    sales::{models::PaymentMethod, service as sales, workday_import::import_workday_sales},
};
use serde_json::{json, Value};
use sqlx::PgPool;

const BARCODE: &str = "7700000000043";
const PRICE: i64 = 420_000;
const TOTAL: i64 = PRICE * 2;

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
         VALUES ($1, '{}'::jsonb, $2, $3, 100)",
    )
    .bind(product_id)
    .bind(BARCODE)
    .bind(PRICE)
    .execute(pool)
    .await
    .unwrap();
    sqlx::query("UPDATE app_settings SET timezone = 'America/Bogota' WHERE id = 1")
        .execute(pool)
        .await
        .unwrap();
}

fn sale(id: &str, payments: Value) -> Value {
    json!({
        "id": id, "invoice": format!("W1-{id}"), "visit_id": null,
        "customer_key": null, "created_at": "2026-12-09T09:00:00-05:00",
        "observations": null, "status": "completed",
        "subtotal": TOTAL, "discount": 0, "tax": 0, "total": TOTAL,
        "items": [{
            "barcode": BARCODE, "name": "Gomitas Trululu 80 g", "quantity": 2,
            "unit_price": PRICE, "discount": 0, "tax": 0, "subtotal": TOTAL
        }],
        "payments": payments
    })
}

fn credit(sale_id: &str, id: &str, amount: i64) -> Value {
    json!({ "id": id, "saleId": sale_id, "storeId": "local:99", "storeName": "Tienda La Esquina",
            "date": "2026-12-09", "dueDate": "2026-12-20", "amount": amount, "note": null })
}

fn workday(sales: Vec<Value>, credits: Vec<Value>) -> Value {
    let mut file = json!({
        "schema_version": 1,
        "export_id": "exp-shift-w1-20261209-1",
        "exported_at": "2026-12-09T18:00:00-05:00",
        "source": { "application": "CashFlow-POS", "device_id": "movil-w1" },
        "worker": { "id": "w1", "name": "Andrés Rojas" },
        "route": null,
        "shift": {
            "id": "shift-w1-20261209-1",
            "opened_at": "2026-12-09T09:00:00-05:00",
            "closed_at": "2026-12-09T09:01:00-05:00",
            "timezone": "America/Bogota",
            "start_location": null, "end_location": null, "breaks": []
        },
        "cash": null,
        "customers_registered": [],
        "visits": [],
        "sales": sales,
        "summary": { "visits_count": 0, "sales_count": 1, "sales_total": TOTAL }
    });
    if !credits.is_empty() {
        file["creditSales"] = json!(credits);
    }
    file
}

async fn import(pool: &PgPool, file: Value) {
    let report = import_workday_sales(pool, file).await.unwrap();
    assert_eq!(report.rejected, vec![], "{report:?}");
}

fn filter() -> ReportFilter {
    ReportFilter {
        date_from: NaiveDate::from_ymd_opt(2026, 12, 9).unwrap(),
        date_to: NaiveDate::from_ymd_opt(2026, 12, 9).unwrap(),
        granularity: Some(Granularity::Day),
        compare_previous: false,
        compare_year_over_year: false,
        category_id: None,
        limit: Some(100),
        rank_by: Some(RankBy::Revenue),
    }
}

async fn sale_id_of(pool: &PgPool, source_sale_id: &str) -> i32 {
    sqlx::query_scalar("SELECT sale_id FROM imported_workday_sales WHERE source_sale_id = $1")
        .bind(source_sale_id)
        .fetch_one(pool)
        .await
        .unwrap()
}

/// Deja la venta como entrega de un conductor para consultar su «por cobrar».
async fn deliverable(pool: &PgPool, sale_id: i32) -> i32 {
    let driver: i32 =
        sqlx::query_scalar("INSERT INTO delivery_drivers (name) VALUES ('Conductor') RETURNING id")
            .fetch_one(pool)
            .await
            .unwrap();
    let route: i32 = sqlx::query_scalar(
        "INSERT INTO delivery_routes (weekday, name, driver_id) VALUES (3, 'Ruta', $1) RETURNING id",
    )
    .bind(driver)
    .fetch_one(pool)
    .await
    .unwrap();
    sqlx::query("UPDATE sales SET delivery_date = '2026-12-09', delivery_route_id = $2 WHERE id = $1")
        .bind(sale_id)
        .bind(route)
        .execute(pool)
        .await
        .unwrap();
    driver
}

async fn amount_due(pool: &PgPool, driver: i32) -> Vec<i64> {
    let day = NaiveDate::from_ymd_opt(2026, 12, 9).unwrap();
    agenda::driver_deliveries(pool, driver, day, day)
        .await
        .unwrap()
        .into_iter()
        .map(|d| d.amount_due)
        .collect()
}

#[sqlx::test(migrations = "./migrations")]
async fn paid_without_method_is_its_own_row_and_does_not_mix_with_cash(pool: PgPool) {
    seed(&pool).await;
    // Una venta con efectivo elegido y otra «Pagado» sin método.
    let explicit = sale("sale-1", json!([{ "method": "cash", "amount": TOTAL }]));
    let default = sale(
        "sale-2",
        json!([{ "method": "cash", "amount": TOTAL, "declared": false }]),
    );
    import(&pool, workday(vec![explicit, default], vec![])).await;

    let stats = reports::get_sales_by_payment_method(&pool, filter()).await.unwrap();
    assert_eq!(stats.len(), 4, "efectivo, tarjeta, transferencia y «sin método»");
    assert_eq!((stats[0].method, stats[0].unspecified), (PaymentMethod::Cash, false));
    assert_eq!(stats[0].amount, TOTAL, "el efectivo declarado no absorbe lo «sin método»");
    assert_eq!(stats[0].tickets, 1);
    assert_eq!(stats[1].amount + stats[2].amount, 0);
    assert_eq!((stats[3].method, stats[3].unspecified), (PaymentMethod::Cash, true));
    assert_eq!(stats[3].amount, TOTAL);
    assert_eq!(stats[3].tickets, 1);
    assert_eq!(stats.iter().map(|s| s.share_bps).sum::<i32>(), 10_000);
    assert_eq!(stats[0].share_bps, 5_000);
    assert_eq!(stats[3].share_bps, 5_000);

    // El detalle marca el pago sin método.
    let detail = sales::get_sale(&pool, sale_id_of(&pool, "sale-2").await).await.unwrap();
    assert_eq!(detail.undeclared_payment_ids, vec![detail.payments[0].id]);
    assert_eq!(detail.credit_total, 0);
    let explicit_detail = sales::get_sale(&pool, sale_id_of(&pool, "sale-1").await).await.unwrap();
    assert!(explicit_detail.undeclared_payment_ids.is_empty());
}

#[sqlx::test(migrations = "./migrations")]
async fn mixed_sale_shows_paid_and_credit_and_agenda_subtracts_the_credit(pool: PgPool) {
    seed(&pool).await;
    let mixed = sale(
        "sale-1",
        json!([{ "method": "cash", "amount": 300_000, "declared": false }]),
    );
    import(
        &pool,
        workday(vec![mixed], vec![credit("sale-1", "c-1", TOTAL - 300_000)]),
    )
    .await;

    let stats = reports::get_sales_by_payment_method(&pool, filter()).await.unwrap();
    let unspecified: Vec<_> = stats.iter().filter(|s| s.unspecified).collect();
    assert_eq!(unspecified.len(), 1);
    assert_eq!(unspecified[0].amount, 300_000, "el fiado no es un cobro");
    assert_eq!(stats.iter().find(|s| !s.unspecified && s.method == PaymentMethod::Cash).unwrap().amount, 0);

    let sale_id = sale_id_of(&pool, "sale-1").await;
    let detail = sales::get_sale(&pool, sale_id).await.unwrap();
    assert_eq!(detail.credit_total, TOTAL - 300_000);
    assert_eq!(detail.payments.iter().map(|p| p.amount).sum::<i64>(), 300_000);
    assert_eq!(detail.sale.total, TOTAL, "la comisión sigue sobre el total vendido");

    // Agenda: lo fiado ya está acordado; no se pide cobrarlo.
    let driver = deliverable(&pool, sale_id).await;
    assert_eq!(amount_due(&pool, driver).await, vec![0]);

    // Un fiado anulado vuelve a ser deuda por cobrar.
    sqlx::query("UPDATE fiados SET status = 'voided', voided_at = NOW() WHERE source_sale_id = 'sale-1'")
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(amount_due(&pool, driver).await, vec![TOTAL - 300_000]);
    assert_eq!(sales::get_sale(&pool, sale_id).await.unwrap().credit_total, 0);
}

#[sqlx::test(migrations = "./migrations")]
async fn fully_credited_sale_has_no_payments_no_report_row_and_nothing_to_collect(pool: PgPool) {
    seed(&pool).await;
    let credited = sale("sale-1", json!([]));
    import(&pool, workday(vec![credited], vec![credit("sale-1", "c-1", TOTAL)])).await;

    let stats = reports::get_sales_by_payment_method(&pool, filter()).await.unwrap();
    assert_eq!(stats.len(), 3, "sin cobros no aparece «sin método»");
    assert!(stats.iter().all(|s| s.amount == 0 && !s.unspecified));

    let sale_id = sale_id_of(&pool, "sale-1").await;
    let detail = sales::get_sale(&pool, sale_id).await.unwrap();
    assert!(detail.payments.is_empty());
    assert_eq!(detail.credit_total, TOTAL);
    assert_eq!(detail.sale.total, TOTAL);

    let driver = deliverable(&pool, sale_id).await;
    assert_eq!(amount_due(&pool, driver).await, vec![0]);
}

#[sqlx::test(migrations = "./migrations")]
async fn an_old_workday_reads_exactly_as_before(pool: PgPool) {
    seed(&pool).await;
    // Jornada vieja: sin `declared`, sin fiado.
    import(
        &pool,
        workday(vec![sale("sale-1", json!([{ "method": "cash", "amount": TOTAL }]))], vec![]),
    )
    .await;

    let stats = reports::get_sales_by_payment_method(&pool, filter()).await.unwrap();
    assert_eq!(
        stats.iter().map(|s| s.method).collect::<Vec<_>>(),
        vec![PaymentMethod::Cash, PaymentMethod::Card, PaymentMethod::Transfer]
    );
    assert!(stats.iter().all(|s| !s.unspecified));
    assert_eq!((stats[0].amount, stats[0].tickets, stats[0].share_bps), (TOTAL, 1, 10_000));

    let sale_id = sale_id_of(&pool, "sale-1").await;
    let detail = sales::get_sale(&pool, sale_id).await.unwrap();
    assert_eq!(detail.credit_total, 0);
    assert!(detail.undeclared_payment_ids.is_empty());

    // Sin fiado, «por cobrar» sigue siendo total − pagado.
    let driver = deliverable(&pool, sale_id).await;
    assert_eq!(amount_due(&pool, driver).await, vec![0]);
    sqlx::query("UPDATE sale_payments SET amount = 100_000 WHERE sale_id = $1")
        .bind(sale_id)
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(amount_due(&pool, driver).await, vec![TOTAL - 100_000]);
}

#[test]
fn the_report_dto_without_the_new_field_still_deserializes() {
    // Un cliente viejo que no manda `unspecified` sigue funcionando (valor por defecto false).
    let stat: pos_lib::modules::reports::dto::PaymentMethodStat = serde_json::from_value(
        json!({ "method": "cash", "tickets": 1, "amount": 5, "share_bps": 10000 }),
    )
    .unwrap();
    assert!(!stat.unspecified);
}
