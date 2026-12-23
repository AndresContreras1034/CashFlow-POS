//! F-7 · Ediciones y anulación de ventas con cantidades fraccionarias («Caja»).
//!
//! Δ de stock exacto en milésimas (una operación por producto), `base_delta` = total nuevo − total
//! viejo (la nómina P4b no cambia), `quantity_milli` en las líneas, antes → ahora con decimales,
//! y la anulación repone lo vendido exacto. La capacidad `fractionalSales` se enciende solo en
//! las pruebas (`import_workday_sales_with`).

use pos_lib::modules::sales::dto::VoidSaleDto;
use pos_lib::modules::sales::models::SaleStatus;
use pos_lib::modules::sales::service as sales_service;
use pos_lib::modules::sales::workday_import::{import_workday_sales, import_workday_sales_with};
use serde_json::{json, Value};
use sqlx::PgPool;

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

/// Edición que deja la venta en `milli`. `original` es la cantidad con la que llegó la venta.
fn edit(id: &str, revision: i64, original: i64, milli: i64) -> Value {
    let total = total_of(milli);
    json!({
        "id": id, "localId": LOCAL, "baseRevision": revision - 1, "revision": revision,
        "editedAt": "2026-12-23T08:15:00-05:00", "reason": "error", "note": "Cambió la cantidad",
        "saleCreatedAt": SALE_AT, "saleTotal": total_of(original),
        "previous": { "total": total_of(original), "discount": 0, "notes": null,
                      "paid": total_of(original), "credit": 0, "items": [] },
        "sale": {
            "observations": null, "subtotal": total, "discount": 0, "tax": 0, "total": total,
            "items": [item(milli)],
            "payments": [{ "method": "cash", "amount": total, "declared": false }]
        },
        "credit": Value::Null
    })
}

async fn stock_milli(pool: &PgPool, variant: i32) -> i64 {
    sqlx::query_scalar("SELECT stock_milli FROM product_variants WHERE id = $1")
        .bind(variant)
        .fetch_one(pool)
        .await
        .unwrap()
}

async fn sale_pk(pool: &PgPool) -> i32 {
    sqlx::query_scalar("SELECT sale_id FROM imported_workday_sales WHERE device_id = $1 AND source_local_id = $2")
        .bind(DEVICE)
        .bind(LOCAL)
        .fetch_one(pool)
        .await
        .unwrap()
}

async fn status(pool: &PgPool, edit_id: &str) -> (String, Option<String>) {
    sqlx::query_as("SELECT status, status_note FROM mobile_sale_edits WHERE device_id = $1 AND edit_id = $2")
        .bind(DEVICE)
        .bind(edit_id)
        .fetch_one(pool)
        .await
        .unwrap_or_else(|error| panic!("la edición {edit_id} no quedó registrada: {error}"))
}

/// Importa la venta (capacidad encendida) y la edita; devuelve el id de la venta.
async fn sold_then_edited(pool: &PgPool, original: i64, edited: i64) -> i32 {
    let first = import_workday_sales_with(pool, workday("exp-1", vec![sale(original)], json!({})), true)
        .await
        .unwrap();
    assert_eq!(first.imported.len(), 1, "{:?}", first.rejected);
    let report = import_workday_sales_with(
        pool,
        workday("exp-2", vec![], json!({ "saleEdits": [edit("e1", 1, original, edited)] })),
        true,
    )
    .await
    .unwrap();
    assert_eq!(report.sale_edits.applied, 1, "{:?} / {:?}", report.sale_edits, status(pool, "e1").await);
    sale_pk(pool).await
}

#[sqlx::test(migrations = "./migrations")]
async fn de_medio_a_tres_cuartos_mueve_el_stock_y_el_importe_exactos(pool: PgPool) {
    let variant = seed(&pool, true).await;
    let sale_id = sold_then_edited(&pool, 500, 750).await;
    // 10 − 0,5 = 9,5 → luego −0,25 = 9,25
    assert_eq!(stock_milli(&pool, variant).await, 9_250);
    let (qm, q, subtotal): (i64, i32, i64) =
        sqlx::query_as("SELECT quantity_milli, quantity, subtotal FROM sale_items WHERE sale_id = $1")
            .bind(sale_id)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!((qm, q, subtotal), (750, 1, 250_000)); // vector S: $3.333 × 0,75 = $2.500
    let (total, changes, base_delta): (i64, Value, i64) = {
        let total: i64 = sqlx::query_scalar("SELECT total FROM sales WHERE id = $1")
            .bind(sale_id)
            .fetch_one(&pool)
            .await
            .unwrap();
        let (changes, base_delta): (Value, i64) =
            sqlx::query_as("SELECT changes_json, base_delta FROM mobile_sale_edits WHERE edit_id = 'e1'")
                .fetch_one(&pool)
                .await
                .unwrap();
        (total, changes, base_delta)
    };
    assert_eq!(total, 250_000);
    assert_eq!(base_delta, 250_000 - 166_700, "nómina P4b: total nuevo − total viejo, en enteros");
    assert!(changes["summary"][0].as_str().unwrap().contains("0,5 → 0,75"), "{changes}");
    // Movimiento exacto: una salida de 0,25 (no «borrar y volver a descontar»).
    let moves: Vec<(String, i64)> = sqlx::query_as(
        "SELECT movement_type::text, quantity_milli FROM inventory_movements WHERE variant_id = $1 ORDER BY id",
    )
    .bind(variant)
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(moves, vec![("sale".to_string(), 500), ("sale".to_string(), 250)]);
}

#[sqlx::test(migrations = "./migrations")]
async fn de_entero_a_fraccion_y_de_fraccion_a_menos(pool: PgPool) {
    let variant = seed(&pool, true).await;
    // 2 → 2,5
    let sale_id = sold_then_edited(&pool, 2000, 2500).await;
    assert_eq!(stock_milli(&pool, variant).await, 10_000 - 2_500);
    let (qm, q): (i64, i32) =
        sqlx::query_as("SELECT quantity_milli, quantity FROM sale_items WHERE sale_id = $1")
            .bind(sale_id)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!((qm, q), (2500, 3));
    // 2,5 → 0,5: el stock SUBE 2 (entrada manual exacta).
    let report = import_workday_sales_with(
        &pool,
        workday("exp-3", vec![], json!({ "saleEdits": [edit("e2", 2, 2000, 500)] })),
        true,
    )
    .await
    .unwrap();
    assert_eq!(report.sale_edits.applied, 1, "{:?}", status(&pool, "e2").await);
    assert_eq!(stock_milli(&pool, variant).await, 10_000 - 500);
    // Y de 0,5 a entero 1: el stock baja 0,5.
    import_workday_sales_with(
        &pool,
        workday("exp-4", vec![], json!({ "saleEdits": [edit("e3", 3, 2000, 1000)] })),
        true,
    )
    .await
    .unwrap();
    assert_eq!(status(&pool, "e3").await.0, "applied");
    assert_eq!(stock_milli(&pool, variant).await, 10_000 - 1_000);
    let qm: i64 = sqlx::query_scalar("SELECT quantity_milli FROM sale_items WHERE sale_id = $1")
        .bind(sale_id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(qm, 1000);
}

#[sqlx::test(migrations = "./migrations")]
async fn la_edicion_con_fraccion_en_una_variante_sin_caja_se_rechaza(pool: PgPool) {
    let variant = seed(&pool, false).await;
    // La venta entera entra (cualquier variante admite enteros).
    let first = import_workday_sales_with(&pool, workday("exp-1", vec![sale(2000)], json!({})), true)
        .await
        .unwrap();
    assert_eq!(first.imported.len(), 1, "{:?}", first.rejected);
    let report = import_workday_sales_with(
        &pool,
        workday("exp-2", vec![], json!({ "saleEdits": [edit("e1", 1, 2000, 2500)] })),
        true,
    )
    .await
    .unwrap();
    assert_eq!(report.sale_edits.rejected, 1, "{:?}", report.sale_edits);
    let (state, note) = status(&pool, "e1").await;
    assert_eq!(state, "rejected");
    assert!(note.unwrap().contains("activa «Caja»"), "motivo claro");
    assert_eq!(stock_milli(&pool, variant).await, 10_000 - 2_000, "no tocó el stock");
    let total: i64 = sqlx::query_scalar("SELECT total FROM sales").fetch_one(&pool).await.unwrap();
    assert_eq!(total, 2 * PRICE, "la venta quedó como estaba");
}

#[sqlx::test(migrations = "./migrations")]
async fn con_la_capacidad_apagada_la_edicion_con_fraccion_se_rechaza(pool: PgPool) {
    let variant = seed(&pool, true).await;
    import_workday_sales_with(&pool, workday("exp-1", vec![sale(2000)], json!({})), true)
        .await
        .unwrap();
    // Lo que usa la app: capacidad en 0.
    let report = import_workday_sales(
        &pool,
        workday("exp-2", vec![], json!({ "saleEdits": [edit("e1", 1, 2000, 2500)] })),
    )
    .await
    .unwrap();
    assert_eq!(report.sale_edits.rejected, 1, "{:?}", report.sale_edits);
    let (state, note) = status(&pool, "e1").await;
    assert_eq!(state, "rejected");
    assert!(note.unwrap().contains("aún no admite ventas por fracciones"));
    assert_eq!(stock_milli(&pool, variant).await, 10_000 - 2_000);
}

#[sqlx::test(migrations = "./migrations")]
async fn anular_una_venta_fraccionada_repone_el_stock_exacto(pool: PgPool) {
    let variant = seed(&pool, true).await;
    let first = import_workday_sales_with(&pool, workday("exp-1", vec![sale(500)], json!({})), true)
        .await
        .unwrap();
    assert_eq!(first.imported.len(), 1, "{:?}", first.rejected);
    assert_eq!(stock_milli(&pool, variant).await, 9_500);
    let sale_id = sale_pk(&pool).await;
    sales_service::void_sale(
        &pool,
        sale_id,
        VoidSaleDto {
            target_status: SaleStatus::Cancelled,
            reason: "Error del vendedor".to_string(),
            performed_by: Some("andres".into()),
        },
    )
    .await
    .unwrap();
    assert_eq!(stock_milli(&pool, variant).await, 10_000, "vector Y: anular 0,5 repone +0,5");
    let (kind, qm): (String, i64) = sqlx::query_as(
        "SELECT movement_type::text, quantity_milli FROM inventory_movements ORDER BY id DESC LIMIT 1",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!((kind.as_str(), qm), ("sale_return", 500));
}

#[sqlx::test(migrations = "./migrations")]
async fn anular_una_venta_entera_sigue_igual(pool: PgPool) {
    let variant = seed(&pool, true).await;
    import_workday_sales_with(&pool, workday("exp-1", vec![sale(3000)], json!({})), true)
        .await
        .unwrap();
    assert_eq!(stock_milli(&pool, variant).await, 7_000);
    let sale_id = sale_pk(&pool).await;
    sales_service::void_sale(
        &pool,
        sale_id,
        VoidSaleDto {
            target_status: SaleStatus::Cancelled,
            reason: "Error del vendedor".to_string(),
            performed_by: Some("andres".into()),
        },
    )
    .await
    .unwrap();
    assert_eq!(stock_milli(&pool, variant).await, 10_000);
}
