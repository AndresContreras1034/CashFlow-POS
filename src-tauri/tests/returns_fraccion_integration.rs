//! F-8 · Devoluciones con cantidades fraccionarias («Caja»).
//!
//! Devolver 0,25 de una venta de 0,75 vale lo proporcional; las partes suman EXACTO el total de
//! la línea; el stock vuelve en milésimas; el informe del vendedor acepta `quantity_milli`; las
//! devoluciones enteras no cambian. La capacidad `fractionalSales` se enciende solo en pruebas.

use chrono::{NaiveDate, Utc};
use pos_lib::modules::returns::{
    dto::{CreateReturnDto, ReturnItemDto, VoidReturnDto},
    models::{ReturnDestination, ReturnReason},
    service,
};
use pos_lib::modules::sales::workday_import::import_workday_sales_with;
use pos_lib::modules::seller_reports::money::{self, MoneyReturnDto};
use pos_lib::modules::seller_reports::validation::{self, ItemQty, ValidateDto};
use serde_json::{json, Value};
use sqlx::PgPool;
use uuid::Uuid;

const REPORT: &str = "6f1c0c3e-8a0e-4c47-9b57-2f3f3f7a1a11";

const BARCODE: &str = "7700000000099";
const PRICE: i64 = 333_300; // $3.333
const SALE_AT: &str = "2026-12-22T09:41:07-05:00";
const DEVICE: &str = "movil-w1";
const LOCAL: i64 = 118;
const SOLD: &str = "sale-shift-w1-1-118";

async fn seed(pool: &PgPool, fractional: bool) -> i32 {
    let category: i32 = sqlx::query_scalar("INSERT INTO categories (name) VALUES ('granel') RETURNING id")
        .fetch_one(pool)
        .await
        .unwrap();
    let product: i32 = sqlx::query_scalar("INSERT INTO products (category_id, name) VALUES ($1, 'Panela') RETURNING id")
        .bind(category)
        .fetch_one(pool)
        .await
        .unwrap();
    let variant: i32 = sqlx::query_scalar(
        "INSERT INTO product_variants (product_id, attributes, barcode, price, stock, allow_negative)
         VALUES ($1, '{}'::jsonb, $2, $3, 10, TRUE) RETURNING id",
    )
    .bind(product)
    .bind(BARCODE)
    .bind(PRICE)
    .fetch_one(pool)
    .await
    .unwrap();
    if fractional {
        sqlx::query("UPDATE product_variants SET fractional = TRUE WHERE id = $1")
            .bind(variant)
            .execute(pool)
            .await
            .unwrap();
    }
    variant
}

/// Importe de línea para el precio de la prueba (COP, sin decimales): mitad lejos de cero.
fn amount(milli: i64) -> i64 {
    // 333 300 × milli / 1000, redondeado al múltiplo de 100 más cercano (mitad hacia afuera).
    let raw = PRICE * milli; // /1000
    let step = 100_000; // 100 centésimas × 1000
    ((raw + step / 2) / step) * 100
}

fn item(milli: i64) -> Value {
    let total = if milli % 1000 == 0 { PRICE * (milli / 1000) } else { amount(milli) };
    let mut line = json!({
        "barcode": BARCODE, "name": "Panela", "quantity": milli / 1000,
        "unit_price": PRICE, "discount": 0, "tax": 0, "subtotal": total
    });
    if milli % 1000 != 0 {
        line["quantity"] = json!(0);
        line["quantity_milli"] = json!(milli);
    }
    line
}

fn total_of(milli: i64) -> i64 {
    if milli % 1000 == 0 { PRICE * (milli / 1000) } else { amount(milli) }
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

fn sale(milli: i64) -> Value {
    let total = total_of(milli);
    json!({
        "id": SOLD, "local_id": LOCAL, "invoice": "W1-118", "visit_id": null,
        "customer_key": null, "created_at": SALE_AT, "observations": null, "status": "completed",
        "subtotal": total, "discount": 0, "tax": 0, "total": total,
        "items": [item(milli)],
        "payments": [{ "method": "cash", "amount": total }]
    })
}


async fn stock_milli(pool: &PgPool, variant: i32) -> i64 {
    sqlx::query_scalar("SELECT stock_milli FROM product_variants WHERE id = $1")
        .bind(variant)
        .fetch_one(pool)
        .await
        .unwrap()
}

async fn sold(pool: &PgPool, milli: i64) -> (i32, i32) {
    let variant = seed(pool, true).await;
    let report = import_workday_sales_with(pool, workday("exp-1", vec![sale(milli)], json!({})), true)
        .await
        .unwrap();
    assert_eq!(report.imported.len(), 1, "{:?}", report.rejected);
    let sale_id: i32 = sqlx::query_scalar("SELECT sale_id FROM imported_workday_sales WHERE source_local_id = $1")
        .bind(LOCAL)
        .fetch_one(pool)
        .await
        .unwrap();
    (variant, sale_id)
}

async fn line_id(pool: &PgPool, sale_id: i32) -> i32 {
    sqlx::query_scalar("SELECT id FROM sale_items WHERE sale_id = $1")
        .bind(sale_id)
        .fetch_one(pool)
        .await
        .unwrap()
}

fn back(sale_id: i32, line: i32, milli: i64) -> CreateReturnDto {
    CreateReturnDto {
        idempotency_key: Uuid::new_v4(),
        sale_id,
        route_id: None,
        deliverer_id: None,
        deliverer_name: None,
        return_date: NaiveDate::from_ymd_opt(2026, 12, 23).unwrap_or_else(|| Utc::now().date_naive()),
        reason_code: ReturnReason::Damaged,
        reason_note: None,
        items: vec![ReturnItemDto {
            sale_item_id: line,
            quantity: 0,
            quantity_milli: Some(milli),
            destination: ReturnDestination::Restock,
        }],
        created_by: Some("ret-op".into()),
    }
}

#[sqlx::test(migrations = "./migrations")]
async fn devolver_un_cuarto_de_tres_cuartos_vale_lo_proporcional(pool: PgPool) {
    let (variant, sale_id) = sold(&pool, 750).await; // stock 10 − 0,75 = 9,25
    let line = line_id(&pool, sale_id).await;
    assert_eq!(stock_milli(&pool, variant).await, 9_250);
    let detail = service::create_return(&pool, back(sale_id, line, 250)).await.unwrap();
    // 250 000 × 250/750 = 83 333,3 → 83 300 (paso de 100).
    assert_eq!(detail.header.total_value, 83_300);
    assert_eq!(detail.items[0].quantity_milli, 250);
    assert_eq!(stock_milli(&pool, variant).await, 9_500, "vuelve 0,25");
}

#[sqlx::test(migrations = "./migrations")]
async fn las_partes_suman_exactamente_lo_cobrado(pool: PgPool) {
    let (variant, sale_id) = sold(&pool, 750).await;
    let line = line_id(&pool, sale_id).await;
    let a = service::create_return(&pool, back(sale_id, line, 250)).await.unwrap();
    let b = service::create_return(&pool, back(sale_id, line, 500)).await.unwrap();
    assert_eq!(a.header.total_value + b.header.total_value, 250_000, "ni un centavo de más ni de menos");
    assert_eq!(stock_milli(&pool, variant).await, 10_000);
    // Ya no queda nada: ni 0,001.
    let error = service::create_return(&pool, back(sale_id, line, 1)).await.map(|_| ()).expect_err("debe rechazar");
    assert!(error.to_string().contains("No se puede devolver más de lo vendido"), "{error}");
}

#[sqlx::test(migrations = "./migrations")]
async fn dos_cuartos_de_medio_y_no_se_puede_pasar(pool: PgPool) {
    let (_, sale_id) = sold(&pool, 500).await;
    let line = line_id(&pool, sale_id).await;
    let a = service::create_return(&pool, back(sale_id, line, 250)).await.unwrap();
    let b = service::create_return(&pool, back(sale_id, line, 250)).await.unwrap();
    assert_eq!(a.header.total_value + b.header.total_value, 166_700); // vector: $3.333 × 0,5
    let error = service::create_return(&pool, back(sale_id, line, 250)).await.map(|_| ()).expect_err("rechaza").to_string();
    assert!(error.contains("Disponible para devolver: 0"), "{error}");
}

#[sqlx::test(migrations = "./migrations")]
async fn pasarse_por_un_milesimo_se_rechaza_con_decimales_y_no_mueve_nada(pool: PgPool) {
    let (variant, sale_id) = sold(&pool, 500).await;
    let line = line_id(&pool, sale_id).await;
    let error = service::create_return(&pool, back(sale_id, line, 501)).await.map(|_| ()).expect_err("rechaza").to_string();
    assert!(error.contains("0,5") && error.contains("0,501"), "{error}");
    assert_eq!(stock_milli(&pool, variant).await, 9_500);
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sale_returns").fetch_one(&pool).await.unwrap();
    assert_eq!(count, 0);
}

#[sqlx::test(migrations = "./migrations")]
async fn anular_la_devolucion_baja_el_stock_exacto_y_libera_lo_devuelto(pool: PgPool) {
    let (variant, sale_id) = sold(&pool, 750).await;
    let line = line_id(&pool, sale_id).await;
    let detail = service::create_return(&pool, back(sale_id, line, 250)).await.unwrap();
    assert_eq!(stock_milli(&pool, variant).await, 9_500);
    service::void_return(
        &pool,
        detail.header.id,
        VoidReturnDto { reason: "error".into(), performed_by: Some("andres".into()) },
    )
    .await
    .unwrap();
    assert_eq!(stock_milli(&pool, variant).await, 9_250);
    // Lo devuelto quedó libre otra vez: se puede devolver todo lo vendido.
    let all = service::create_return(&pool, back(sale_id, line, 750)).await.unwrap();
    assert_eq!(all.header.total_value, 250_000);
}

#[sqlx::test(migrations = "./migrations")]
async fn la_vista_previa_y_lo_devolvible_traen_milesimas(pool: PgPool) {
    let (_, sale_id) = sold(&pool, 750).await;
    let line = line_id(&pool, sale_id).await;
    service::create_return(&pool, back(sale_id, line, 250)).await.unwrap();
    let returnable = service::get_returnable_sale(&pool, sale_id).await.unwrap();
    let item = &returnable.items[0];
    assert_eq!((item.sold_milli, item.returned_milli, item.available_milli), (750, 250, 500));
    let preview = service::preview_return(&pool, sale_id, back(sale_id, line, 500).items).await.unwrap();
    assert_eq!(preview.lines[0].quantity_milli, Some(500));
    assert_eq!(preview.total_value, 166_700);
}

// ───────── Informe del vendedor con fracción ─────────

fn report_workday(milli: i64) -> Value {
    let total = total_of(750);
    workday(
        "exp-rep",
        vec![sale(750)],
        json!({ "returnReports": [{
            "id": REPORT, "createdAt": "2026-12-23T10:00:00-05:00", "reportDate": "2026-12-23",
            "storeId": "TDA:5", "storeName": "Tienda La Esquina", "reason": "damaged", "kind": "return",
            "note": "Rotas", "saleLocalId": LOCAL, "saleInvoice": "W1-118",
            "saleCreatedAt": SALE_AT, "saleTotal": total,
            "items": [{ "productId": BARCODE, "name": "Panela", "quantity": 0, "quantity_milli": milli }]
        }] }),
    )
}

async fn report_pk(pool: &PgPool) -> i64 {
    sqlx::query_scalar("SELECT id FROM seller_return_reports WHERE report_id = $1::uuid")
        .bind(REPORT)
        .fetch_one(pool)
        .await
        .unwrap()
}

#[sqlx::test(migrations = "./migrations")]
async fn el_informe_con_fraccion_se_valida_repone_y_devuelve_el_dinero_exacto(pool: PgPool) {
    let variant = seed(&pool, true).await;
    let report = import_workday_sales_with(&pool, report_workday(250), true).await.unwrap();
    assert_eq!(report.imported.len(), 1, "{:?}", report.rejected);
    let id = report_pk(&pool).await;
    let (declared,): (i64,) = sqlx::query_as("SELECT quantity_milli FROM seller_return_report_items WHERE report_pk = $1")
        .bind(id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(declared, 250);
    let done = validation::validate(
        &pool,
        id,
        ValidateDto { decision: "accepted".into(), performed_by: Some("andres".into()), ..Default::default() },
    )
    .await
    .unwrap();
    assert_eq!(done.validation_status, "accepted");
    assert_eq!(stock_milli(&pool, variant).await, 9_500, "10 − 0,75 + 0,25");
    let detail = money::return_money(&pool, id, MoneyReturnDto { performed_by: Some("andres".into()), ..Default::default() })
        .await
        .unwrap();
    assert_eq!(detail.header.total_value, 83_300);
    assert_eq!(detail.items[0].quantity_milli, 250);
    assert_eq!(stock_milli(&pool, variant).await, 9_500, "el dinero no repone dos veces");
}

#[sqlx::test(migrations = "./migrations")]
async fn ajustar_un_informe_a_una_fraccion_y_el_tope_por_venta(pool: PgPool) {
    let variant = seed(&pool, true).await;
    import_workday_sales_with(&pool, report_workday(750), true).await.unwrap();
    let id = report_pk(&pool).await;
    let item_id: i64 = sqlx::query_scalar("SELECT id FROM seller_return_report_items WHERE report_pk = $1")
        .bind(id)
        .fetch_one(&pool)
        .await
        .unwrap();
    let adjusted = ValidateDto {
        decision: "adjusted".into(),
        items: vec![ItemQty { item_id, accepted_qty: 0, accepted_qty_milli: Some(300), discard: false }],
        note: Some("Solo 0,3".into()),
        performed_by: Some("andres".into()),
        ..Default::default()
    };
    validation::validate(&pool, id, adjusted).await.unwrap();
    assert_eq!(stock_milli(&pool, variant).await, 9_550); // 9,25 + 0,3
    let (accepted,): (i64,) = sqlx::query_as("SELECT accepted_qty_milli FROM seller_return_report_items WHERE id = $1")
        .bind(item_id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(accepted, 300);
}

#[sqlx::test(migrations = "./migrations")]
async fn un_informe_con_fraccion_mal_formada_o_incoherente_no_se_traga(pool: PgPool) {
    seed(&pool, true).await;
    for (n, bad) in [json!(-5), json!(0), json!("0,5"), json!(1.5)].into_iter().enumerate() {
        let mut file = report_workday(250);
        file["export_id"] = json!(format!("exp-bad-{n}"));
        file["shift"]["id"] = json!(format!("shift-bad-{n}"));
        file["returnReports"][0]["items"][0]["quantity_milli"] = bad.clone();
        let result = import_workday_sales_with(&pool, file, true).await.unwrap();
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM seller_return_reports").fetch_one(&pool).await.unwrap();
        assert_eq!(count, 0, "{bad}: no debe guardarse ({:?})", result.rejected);
    }
    // quantity y quantity_milli que no coinciden.
    let mut file = report_workday(250);
    file["returnReports"][0]["items"][0]["quantity"] = json!(3);
    file["export_id"] = json!("exp-bad-mismatch");
    file["shift"]["id"] = json!("shift-bad-mismatch");
    import_workday_sales_with(&pool, file, true).await.unwrap();
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM seller_return_reports").fetch_one(&pool).await.unwrap();
    assert_eq!(count, 0);
}

#[sqlx::test(migrations = "./migrations")]
async fn una_devolucion_entera_de_siempre_queda_igual(pool: PgPool) {
    // Misma venta pero entera (2 unidades): devolver 1 vale la mitad exacta y el stock sube 1.
    let (variant, sale_id) = sold(&pool, 2_000).await;
    let line = line_id(&pool, sale_id).await;
    let mut dto = back(sale_id, line, 0);
    dto.items[0].quantity = 1;
    dto.items[0].quantity_milli = None;
    let detail = service::create_return(&pool, dto).await.unwrap();
    assert_eq!(detail.header.total_value, PRICE);
    assert_eq!((detail.items[0].quantity, detail.items[0].quantity_milli), (1, 1_000));
    assert_eq!(stock_milli(&pool, variant).await, 9_000);
}
