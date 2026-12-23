//! F-12 · Prueba de contrato cruzada FRACCIONARIA celular ↔ PC.
//!
//! Los archivos de `tests/data/cross/fraccion/movil-a-pc/` los GENERÓ el código real del celular
//! (`src/test/crossContract.generate.test.ts`, rama `feat/movil-f12-fixtures`, firmados con la clave de
//! prueba [7; 32]). Aquí el código real del PC los importa contra una base desechable y se comprueban
//! valores exactos: ventas, stock en milésimas, fiado, edición e informe de devolución con
//! `quantity: 0` + `quantity_milli`. La capacidad `fractionalSales` se enciende SOLO en la prueba
//! (`import_workday_sales_with`); en el PC sigue apagada.

use std::path::PathBuf;

use pos_lib::modules::sales::workday_devices::{self, PairDeviceDto};
use pos_lib::modules::sales::workday_import::{import_workday_sales_with, WorkdaySalesImportReport};
use pos_lib::modules::seller_reports::money::{self, MoneyReturnDto};
use pos_lib::modules::seller_reports::validation::{self, ValidateDto};
use serde_json::Value;
use sqlx::PgPool;

const CAJA: &str = "7700000000067";
const CHO: &str = "7700000000050";
const DEVICE: &str = "movil-w1";
const SHIFT: &str = "sale-shift-w1-20261223-20261223170000-";

fn load(name: &str) -> Value {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/data/cross/fraccion/movil-a-pc")
        .join(format!("{name}.json"));
    let text = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    serde_json::from_str(&text).unwrap()
}

async fn seed(pool: &PgPool) {
    sqlx::query("INSERT INTO customers (id, name) VALUES (12, 'La Esquina')").execute(pool).await.unwrap();
    let category: i32 = sqlx::query_scalar("INSERT INTO categories (name) VALUES ('mercado') RETURNING id")
        .fetch_one(pool)
        .await
        .unwrap();
    for (barcode, name, price, fractional) in [(CAJA, "Queso · Caja", 333_300_i64, true), (CHO, "Chocolatina", 100_000, false)] {
        let product: i32 = sqlx::query_scalar("INSERT INTO products (category_id, name) VALUES ($1, $2) RETURNING id")
            .bind(category)
            .bind(name)
            .fetch_one(pool)
            .await
            .unwrap();
        let stock = if fractional { 10 } else { 200 };
        sqlx::query(
            "INSERT INTO product_variants (product_id, attributes, barcode, price, stock, allow_negative)
             VALUES ($1, '{}'::jsonb, $2, $3, $4, TRUE)",
        )
        .bind(product)
        .bind(barcode)
        .bind(price)
        .bind(stock)
        .execute(pool)
        .await
        .unwrap();
        if fractional {
            sqlx::query("UPDATE product_variants SET fractional = TRUE WHERE barcode = $1")
                .bind(barcode)
                .execute(pool)
                .await
                .unwrap();
        }
    }
}

async fn pair(pool: &PgPool) {
    workday_devices::set_require_signature(pool, true).await.unwrap();
    let inspection = workday_devices::inspect(pool, load("13-fraccion-ventas")).await.unwrap();
    assert_eq!(inspection.device_id.as_deref(), Some(DEVICE));
    workday_devices::pair_device(
        pool,
        PairDeviceDto {
            device_id: inspection.device_id.unwrap(),
            public_key: inspection.public_key.unwrap(),
            label: Some("Celular de prueba".into()),
        },
    )
    .await
    .unwrap();
}

async fn import(pool: &PgPool, name: &str) -> WorkdaySalesImportReport {
    let report = import_workday_sales_with(pool, load(name), true).await.unwrap_or_else(|e| panic!("{name}: {e}"));
    assert!(report.signed, "{name} debe llegar firmada");
    report
}

async fn stock_milli(pool: &PgPool, barcode: &str) -> i64 {
    sqlx::query_scalar("SELECT stock_milli FROM product_variants WHERE barcode = $1")
        .bind(barcode)
        .fetch_one(pool)
        .await
        .unwrap()
}

async fn total_of(pool: &PgPool, local: i64) -> i64 {
    sqlx::query_scalar(
        "SELECT s.total FROM sales s JOIN imported_workday_sales i ON i.sale_id = s.id WHERE i.source_sale_id = $1",
    )
    .bind(format!("{SHIFT}{local}"))
    .fetch_one(pool)
    .await
    .unwrap()
}

#[sqlx::test(migrations = "./migrations")]
async fn las_ventas_fraccionarias_del_celular_se_importan_exactas(pool: PgPool) {
    seed(&pool).await;
    pair(&pool).await;
    let report = import(&pool, "13-fraccion-ventas").await;
    assert_eq!((report.imported.len(), report.rejected.len()), (3, 0), "{:?}", report.rejected);
    // Totales del celular, al centavo (F1 con descuento de línea y global; F2 mixta; F3).
    assert_eq!((total_of(&pool, 1).await, total_of(&pool, 2).await, total_of(&pool, 3).await), (423_300, 166_700, 166_700));
    // Líneas: 0,75 y 0,5 en milésimas, importes del celular.
    let lines: Vec<(i64, i64)> = sqlx::query_as(
        "SELECT si.quantity_milli, si.subtotal FROM sale_items si
           JOIN imported_workday_sales i ON i.sale_id = si.sale_id
          WHERE i.source_sale_id = $1 AND si.quantity_milli % 1000 <> 0",
    )
    .bind(format!("{SHIFT}1"))
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(lines, vec![(750, 233_300)]);
    // Stock: Caja 10 − 0,75 − 0,5 − 0,5 = 8,25; chocolatinas 200 − 2.
    assert_eq!((stock_milli(&pool, CAJA).await, stock_milli(&pool, CHO).await), (8_250, 198_000));
    // F2: efectivo 66.700 + fiado 100.000.
    let fiado: Vec<(i64,)> = sqlx::query_as("SELECT total FROM fiados ORDER BY id").fetch_all(&pool).await.unwrap();
    assert_eq!(fiado, vec![(100_000,)]);
    let cash: i64 = sqlx::query_scalar(
        "SELECT COALESCE(SUM(p.amount), 0)::BIGINT FROM sale_payments p JOIN imported_workday_sales i ON i.sale_id = p.sale_id WHERE i.source_sale_id = $1",
    )
    .bind(format!("{SHIFT}2"))
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(cash, 66_700);
    // Reimportar el mismo archivo no duplica nada.
    let _ = import_workday_sales_with(&pool, load("13-fraccion-ventas"), true).await;
    let sales: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM sales").fetch_one(&pool).await.unwrap();
    assert_eq!((sales, stock_milli(&pool, CAJA).await), (3, 8_250), "reimportar no duplica ventas ni mueve stock");
}

#[sqlx::test(migrations = "./migrations")]
async fn la_edicion_de_medio_a_tres_cuartos_del_celular_se_aplica_exacta(pool: PgPool) {
    seed(&pool).await;
    pair(&pool).await;
    import(&pool, "13-fraccion-ventas").await;
    let report = import(&pool, "15-fraccion-edicion").await;
    assert_eq!(report.sale_edits.applied, 1, "{:?}", report.sale_edits);
    assert_eq!(total_of(&pool, 3).await, 250_000);
    let base_delta: i64 = sqlx::query_scalar("SELECT base_delta FROM mobile_sale_edits LIMIT 1").fetch_one(&pool).await.unwrap();
    assert_eq!(base_delta, 83_300, "Δ importe +$833");
    // 10 − 0,75 − 0,5 − 0,75 = 8.
    assert_eq!(stock_milli(&pool, CAJA).await, 8_000);
}

#[sqlx::test(migrations = "./migrations")]
async fn el_informe_de_devolucion_con_cuarto_de_caja_repone_y_devuelve_el_dinero(pool: PgPool) {
    seed(&pool).await;
    pair(&pool).await;
    import(&pool, "13-fraccion-ventas").await;
    import(&pool, "15-fraccion-edicion").await;
    let report = import(&pool, "14-fraccion-devolucion").await;
    assert!(report.rejected.is_empty(), "{:?}", report.rejected);
    let id: i64 = sqlx::query_scalar("SELECT id FROM seller_return_reports").fetch_one(&pool).await.unwrap();
    let (declared, link): (i64, String) = sqlx::query_as(
        "SELECT i.quantity_milli, r.sale_link FROM seller_return_report_items i JOIN seller_return_reports r ON r.id = i.report_pk WHERE r.id = $1",
    )
    .bind(id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!((declared, link.as_str()), (250, "linked"));
    validation::validate(&pool, id, ValidateDto { decision: "accepted".into(), performed_by: Some("andres".into()), ..Default::default() })
        .await
        .unwrap();
    assert_eq!(stock_milli(&pool, CAJA).await, 8_250, "8,0 + 0,25 al validar");
    let detail = money::return_money(&pool, id, MoneyReturnDto { performed_by: Some("andres".into()), ..Default::default() })
        .await
        .unwrap();
    assert_eq!(detail.items[0].quantity_milli, 250);
    assert_eq!(stock_milli(&pool, CAJA).await, 8_250, "el dinero no repone dos veces");
    // DIVERGENCIA CONOCIDA con la cifra del celular (77.800 = 233.300 × 250/750, sin el descuento
    // global de 10.000): el PC reparte ese descuento entre las líneas como lo hizo la venta
    // (neto de la Caja 227.916) y devuelve lo realmente cobrado: 227.916 × 250/750 = 75.972 → 76.000.
    assert_eq!(detail.header.total_value, 76_000);
}
