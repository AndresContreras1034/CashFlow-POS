//! F-9 · Reportes, ticket y agenda con ventas fraccionadas.
//!
//! Costo, unidades (piso + milésimas exactas), valoración de inventario y ranking con 0,75 u.;
//! y las bases solo-enteras siguen dando exactamente lo de siempre. `fractionalSales` sigue OFF.

use pos_lib::modules::agenda::publish::return_validations;
use pos_lib::modules::reports::dto::{RankBy, ReportFilter};
use pos_lib::modules::reports::service;
use pos_lib::modules::sales::workday_import::import_workday_sales_with;
use pos_lib::modules::seller_reports::validation::{self, ItemQty, ValidateDto};
use serde_json::{json, Value};
use sqlx::PgPool;

const COST: i64 = 200_000; // $2.000 por unidad
const REPORT: &str = "6f1c0c3e-8a0e-4c47-9b57-2f3f3f7a1a11";

fn filter(rank: Option<RankBy>) -> ReportFilter {
    ReportFilter {
        date_from: "2026-12-22".parse().unwrap(),
        date_to: "2026-12-22".parse().unwrap(),
        granularity: None,
        compare_previous: false,
        compare_year_over_year: false,
        category_id: None,
        limit: None,
        rank_by: rank,
    }
}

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


async fn sale_tax(pool: &PgPool) -> i64 {
    sqlx::query_scalar("SELECT tax FROM sales").fetch_one(pool).await.unwrap()
}

async fn with_sale(pool: &PgPool, milli: i64) -> i32 {
    let variant = seed(pool, true).await;
    sqlx::query("UPDATE product_variants SET cost = $2 WHERE id = $1")
        .bind(variant)
        .bind(COST)
        .execute(pool)
        .await
        .unwrap();
    let report = import_workday_sales_with(pool, workday("exp-1", vec![sale(milli)], json!({})), true)
        .await
        .unwrap();
    assert_eq!(report.imported.len(), 1, "{:?}", report.rejected);
    variant
}

#[sqlx::test(migrations = "./migrations")]
async fn kpis_costo_y_unidades_con_tres_cuartos(pool: PgPool) {
    with_sale(&pool, 750).await;
    let kpis = service::get_dashboard_kpis(&pool, filter(None)).await.unwrap().current;
    assert_eq!(kpis.gross_sales, 250_000);
    assert_eq!(kpis.cogs, 150_000, "$2.000 × 0,75");
    assert_eq!((kpis.units_sold, kpis.units_sold_milli), (0, 750), "piso y exacto");
    assert_eq!(kpis.items_without_cost, 0);
}

#[sqlx::test(migrations = "./migrations")]
async fn ranking_de_productos_trae_unidades_exactas_y_ganancia(pool: PgPool) {
    let variant = with_sale(&pool, 750).await;
    let top = service::get_top_products(&pool, filter(Some(RankBy::Units))).await.unwrap();
    assert_eq!(top.len(), 1);
    assert_eq!(top[0].variant_id, variant);
    assert_eq!((top[0].units, top[0].units_milli), (0, 750));
    let tax = sale_tax(&pool).await; // el IVA incluido lo calcula la importación
    assert_eq!(top[0].revenue, 250_000 - tax);
    assert_eq!(top[0].profit, 250_000 - tax - 150_000);
}

#[sqlx::test(migrations = "./migrations")]
async fn valoracion_de_inventario_cuenta_la_existencia_decimal(pool: PgPool) {
    with_sale(&pool, 750).await; // existencia 10 − 0,75 = 9,25
    let valuation = service::get_inventory_valuation(&pool, filter(None)).await.unwrap();
    assert_eq!(valuation.value_at_cost, 1_850_000, "9,25 × $2.000");
    assert_eq!(valuation.potential_sale_value, 3_083_025, "9,25 × $3.333");
    assert_eq!(valuation.units_in_stock, 9);
}

#[sqlx::test(migrations = "./migrations")]
async fn una_venta_entera_da_lo_de_siempre(pool: PgPool) {
    with_sale(&pool, 2_000).await; // 2 unidades
    let kpis = service::get_dashboard_kpis(&pool, filter(None)).await.unwrap().current;
    assert_eq!((kpis.units_sold, kpis.units_sold_milli), (2, 2_000));
    assert_eq!(kpis.cogs, 2 * COST);
    assert_eq!(kpis.gross_sales, 2 * PRICE);
    let top = service::get_top_products(&pool, filter(Some(RankBy::Units))).await.unwrap();
    assert_eq!((top[0].units, top[0].units_milli, top[0].profit), (2, 2_000, 2 * PRICE - sale_tax(&pool).await - 2 * COST));
    let valuation = service::get_inventory_valuation(&pool, filter(None)).await.unwrap();
    assert_eq!((valuation.value_at_cost, valuation.units_in_stock), (8 * COST, 8));
}

// ───────── Agenda publicada ─────────

fn report_workday(milli: i64) -> Value {
    workday(
        "exp-rep",
        vec![sale(750)],
        json!({ "returnReports": [{
            "id": REPORT, "createdAt": "2026-12-23T10:00:00-05:00", "reportDate": "2026-12-23",
            "storeId": "TDA:5", "storeName": "Tienda La Esquina", "reason": "damaged", "kind": "return",
            "note": "Rotas", "saleLocalId": LOCAL, "saleInvoice": "W1-118",
            "saleCreatedAt": SALE_AT, "saleTotal": total_of(750),
            "items": [{ "productId": BARCODE, "name": "Panela", "quantity": 0, "quantity_milli": milli }]
        }] }),
    )
}

#[sqlx::test(migrations = "./migrations")]
async fn la_agenda_publica_lo_aceptado_exacto_solo_si_hay_fraccion(pool: PgPool) {
    seed(&pool, true).await;
    import_workday_sales_with(&pool, report_workday(500), true).await.unwrap();
    let id: i64 = sqlx::query_scalar("SELECT id FROM seller_return_reports WHERE report_id = $1::uuid")
        .bind(REPORT)
        .fetch_one(&pool)
        .await
        .unwrap();
    let item_id: i64 = sqlx::query_scalar("SELECT id FROM seller_return_report_items WHERE report_pk = $1")
        .bind(id)
        .fetch_one(&pool)
        .await
        .unwrap();
    let adjusted = ValidateDto {
        decision: "adjusted".into(),
        items: vec![ItemQty { item_id, accepted_qty: 0, accepted_qty_milli: Some(250), discard: false }],
        note: Some("Solo 0,25".into()),
        performed_by: Some("andres".into()),
        ..Default::default()
    };
    validation::validate(&pool, id, adjusted).await.unwrap();
    let published = return_validations(&pool, "w1", chrono::Utc::now()).await.unwrap();
    let json = serde_json::to_value(published.iter().find(|v| v.report_id == REPORT).unwrap()).unwrap();
    assert_eq!(json["acceptedQtyMilli"], 250, "{json}");
    assert_eq!(json["acceptedQty"], 0, "el entero es el piso");
    assert_eq!(json["items"][0]["quantityMilli"], 500);
    assert_eq!(json["items"][0]["acceptedQtyMilli"], 250);
}
