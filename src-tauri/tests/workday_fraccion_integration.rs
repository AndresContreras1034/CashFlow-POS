//! F-6 · Importación de una jornada con líneas fraccionarias (variante «Caja»).
//!
//! El PC RECALCULA el importe de cada línea con `line_amount` (la misma función que el celular)
//! y exige igualdad exacta con el subtotal que llega. Los vectores compartidos
//! (`tests/data/cross/fraccion/vectores.json`) fijan los importes. La capacidad `fractionalSales`
//! sigue apagada en la app: aquí se enciende con `import_workday_sales_with`.

use pos_lib::modules::sales::workday_import::{
    import_workday_sales, import_workday_sales_with, retry_import_with,
};
use serde_json::{json, Value};
use sqlx::PgPool;

const BARCODE: &str = "7700000000099";
const WHOLE_BARCODE: &str = "7700000000043";
const PRICE: i64 = 333_300;
const VECTORS: &str = include_str!("data/cross/fraccion/vectores.json");

async fn seed(pool: &PgPool, fractional: bool) -> i32 {
    let category: i32 =
        sqlx::query_scalar("INSERT INTO categories (name) VALUES ('granel') RETURNING id")
            .fetch_one(pool)
            .await
            .unwrap();
    let product: i32 = sqlx::query_scalar(
        "INSERT INTO products (category_id, name) VALUES ($1, 'Panela') RETURNING id",
    )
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
        set_fractional(pool, variant, true).await;
    }
    // Una variante entera aparte (no «Caja»), para mezclar líneas.
    let whole_product: i32 = sqlx::query_scalar(
        "INSERT INTO products (category_id, name) VALUES ($1, 'Gomitas') RETURNING id",
    )
    .bind(category)
    .fetch_one(pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO product_variants (product_id, attributes, barcode, price, stock)
         VALUES ($1, '{}'::jsonb, $2, 100000, 50)",
    )
    .bind(whole_product)
    .bind(WHOLE_BARCODE)
    .execute(pool)
    .await
    .unwrap();
    variant
}

async fn set_fractional(pool: &PgPool, variant: i32, value: bool) {
    sqlx::query("UPDATE product_variants SET fractional = $2 WHERE id = $1")
        .bind(variant)
        .bind(value)
        .execute(pool)
        .await
        .unwrap();
}

async fn set_decimals(pool: &PgPool, decimals: i64) {
    sqlx::query("UPDATE app_settings SET currency_decimals = $1 WHERE id = 1")
        .bind(decimals as i16)
        .execute(pool)
        .await
        .unwrap();
}

/// Línea de jornada. `milli` fracción → `quantity: 0` + `quantity_milli`; entera → `quantity`.
fn item(barcode: &str, milli: i64, price: i64, discount: i64, subtotal: i64) -> Value {
    let mut line = json!({
        "barcode": barcode, "name": "x", "quantity": milli / 1000,
        "unit_price": price, "discount": discount, "tax": 0, "subtotal": subtotal
    });
    if milli % 1000 != 0 {
        line["quantity"] = json!(0);
        line["quantity_milli"] = json!(milli);
    }
    line
}

/// Venta con las líneas dadas (cada una: barcode, milli, precio, descuento, subtotal), pagada en
/// efectivo. `n` da id, hora y factura distintos.
fn sale(n: u32, lines: &[(&str, i64, i64, i64, i64)]) -> Value {
    let gross: i64 = lines.iter().map(|l| l.4 + l.3).sum();
    let discount: i64 = lines.iter().map(|l| l.3).sum();
    let total = gross - discount;
    json!({
        "id": format!("sale-{n}"), "invoice": format!("W1-{n}"), "visit_id": null,
        "customer_key": null, "created_at": format!("2026-12-09T09:{:02}:00-05:00", n % 60),
        "observations": null, "status": "completed",
        "subtotal": gross, "discount": discount, "tax": 0, "total": total,
        "items": lines.iter().map(|l| item(l.0, l.1, l.2, l.3, l.4)).collect::<Vec<_>>(),
        "payments": [{ "method": "cash", "amount": total }]
    })
}

fn workday(export: &str, sales: Vec<Value>) -> Value {
    json!({
        "schema_version": 1, "export_id": export, "exported_at": "2026-12-09T18:00:00-05:00",
        "source": { "application": "CashFlow-POS", "device_id": "movil-w1" },
        "worker": { "id": "w1", "name": "Andrés Rojas" }, "route": null,
        "shift": { "id": export, "opened_at": "2026-12-09T09:00:00-05:00",
                   "closed_at": "2026-12-09T09:01:00-05:00", "timezone": "America/Bogota",
                   "start_location": null, "end_location": null, "breaks": [] },
        "cash": null, "customers_registered": [], "visits": [],
        "sales": sales,
        "summary": { "visits_count": 0, "sales_count": 0, "sales_total": 0 }
    })
}

async fn stock_milli(pool: &PgPool, variant: i32) -> i64 {
    sqlx::query_scalar("SELECT stock_milli FROM product_variants WHERE id = $1")
        .bind(variant)
        .fetch_one(pool)
        .await
        .unwrap()
}

async fn count(pool: &PgPool, table: &str) -> i64 {
    sqlx::query_scalar(&format!("SELECT COUNT(*) FROM {table}"))
        .fetch_one(pool)
        .await
        .unwrap()
}

// ----------------------------------------------------------------------------------------
// Vectores compartidos
// ----------------------------------------------------------------------------------------

#[sqlx::test(migrations = "./migrations")]
async fn los_vectores_de_linea_se_importan_con_el_mismo_importe(pool: PgPool) {
    let variant = seed(&pool, true).await;
    sqlx::query("UPDATE product_variants SET stock_milli = 5000000 WHERE id = $1")
        .bind(variant)
        .execute(&pool)
        .await
        .unwrap();
    let doc: Value = serde_json::from_str(VECTORS).unwrap();
    let mut checked = 0;
    let mut n = 0;
    for case in doc["casos"].as_array().unwrap() {
        for sub in case["subcasos"].as_array().unwrap() {
            if sub["tipo"] != "linea" {
                continue;
            }
            n += 1;
            let price = sub["precio_centimas"].as_i64().unwrap();
            let milli = sub["qty_milli"].as_i64().unwrap();
            set_decimals(&pool, sub["decimals"].as_i64().unwrap()).await;
            if sub.get("error").is_some() {
                // Importe que redondea a cero: se rechaza esa venta, con motivo.
                let line = [(BARCODE, milli, price, 0, 0)];
                let report = import_workday_sales_with(
                    &pool,
                    workday(&format!("v-{n}"), vec![sale(n, &line)]),
                    true,
                )
                .await
                .unwrap();
                assert_eq!(report.imported.len(), 0, "caso {}", case["id"]);
                assert!(report.rejected[0].reason.contains("unidad mínima"), "{:?}", report.rejected);
                continue;
            }
            let amount = sub["importe_centimas"].as_i64().unwrap();
            let line = [(BARCODE, milli, price, 0, amount)];
            // 1. El importe del vector entra tal cual.
            let report =
                import_workday_sales_with(&pool, workday(&format!("v-{n}"), vec![sale(n, &line)]), true)
                    .await
                    .unwrap();
            assert_eq!(report.rejected, vec![], "caso {}", case["id"]);
            assert_eq!(report.imported.len(), 1, "caso {}", case["id"]);
            let (qm, subtotal): (i64, i64) = sqlx::query_as(
                "SELECT si.quantity_milli, si.subtotal FROM sale_items si
                 JOIN imported_workday_sales i ON i.sale_id = si.sale_id
                 WHERE i.source_sale_id = $1",
            )
            .bind(format!("sale-{n}"))
            .fetch_one(&pool)
            .await
            .unwrap();
            assert_eq!((qm, subtotal), (milli, amount), "caso {}", case["id"]);
            // 2. Un centavo de diferencia NO se corrige: se rechaza esa venta.
            if amount > 0 {
                let wrong = [(BARCODE, milli, price, 0, amount + 1)];
                let m = n + 1000;
                let report = import_workday_sales_with(
                    &pool,
                    workday(&format!("w-{n}"), vec![sale(m, &wrong)]),
                    true,
                )
                .await
                .unwrap();
                assert_eq!(report.imported.len(), 0, "caso {}", case["id"]);
                assert!(
                    report.rejected[0].reason.contains("no coincide con cantidad × precio"),
                    "{:?}",
                    report.rejected
                );
            }
            checked += 1;
        }
    }
    assert!(checked >= 20, "se esperaban los 22 casos de línea, hubo {checked}");
}

// ----------------------------------------------------------------------------------------
// Stock y línea guardada
// ----------------------------------------------------------------------------------------

#[sqlx::test(migrations = "./migrations")]
async fn una_fraccion_baja_el_stock_en_milesimas_y_guarda_la_linea(pool: PgPool) {
    let variant = seed(&pool, true).await;
    let line = [(BARCODE, 500, PRICE, 0, 166_700)];
    let report = import_workday_sales_with(&pool, workday("e1", vec![sale(1, &line)]), true)
        .await
        .unwrap();
    assert_eq!(report.imported.len(), 1, "{:?}", report.rejected);
    // 10 − 0,5 = 9,5
    assert_eq!(stock_milli(&pool, variant).await, 9_500);
    let (q, qm, unit, subtotal): (i32, i64, i64, i64) = sqlx::query_as(
        "SELECT quantity, quantity_milli, unit_price, subtotal FROM sale_items",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!((q, qm, unit, subtotal), (1, 500, PRICE, 166_700));
    let (mq, before, after): (i64, i64, i64) = sqlx::query_as(
        "SELECT quantity_milli, stock_before_milli, stock_after_milli
           FROM inventory_movements WHERE sale_id IS NOT NULL",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!((mq, before, after), (500, 10_000, 9_500));
    let total: i64 = sqlx::query_scalar("SELECT total FROM sales")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(total, 166_700);
}

#[sqlx::test(migrations = "./migrations")]
async fn la_venta_fraccionada_mezcla_lineas_enteras_y_con_descuento(pool: PgPool) {
    let variant = seed(&pool, true).await;
    // 0,5 × 3.333 = 1.666,5 → 1.667 (166.700), descuento de línea 16.700 → neto 150.000;
    // más 2 enteros de 1.000.
    let lines = [(BARCODE, 500, PRICE, 16_700, 150_000), (WHOLE_BARCODE, 2000, 100_000, 0, 200_000)];
    let report = import_workday_sales_with(&pool, workday("e1", vec![sale(1, &lines)]), true)
        .await
        .unwrap();
    assert_eq!(report.imported.len(), 1, "{:?}", report.rejected);
    assert_eq!(stock_milli(&pool, variant).await, 9_500);
    let total: i64 = sqlx::query_scalar("SELECT total FROM sales")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(total, 350_000);
}

// ----------------------------------------------------------------------------------------
// Rechazos: solo esa venta, nunca la jornada
// ----------------------------------------------------------------------------------------

#[sqlx::test(migrations = "./migrations")]
async fn con_la_capacidad_apagada_se_rechaza_solo_la_venta_fraccionaria(pool: PgPool) {
    let variant = seed(&pool, true).await;
    let whole = [(WHOLE_BARCODE, 1000, 100_000, 0, 100_000)];
    let frac = [(BARCODE, 500, PRICE, 0, 166_700)];
    let file = workday("e1", vec![sale(1, &whole), sale(2, &frac)]);
    // Lo que usa la app (capacidad en 0).
    let report = import_workday_sales(&pool, file).await.unwrap();
    assert_eq!(report.imported.len(), 1, "la venta entera sigue");
    assert_eq!(report.rejected.len(), 1);
    let rejected = &report.rejected[0];
    assert_eq!(rejected.source_sale_id, "sale-2");
    assert!(rejected.retryable);
    assert!(
        rejected.reason.contains("aún no admite ventas por fracciones") && rejected.reason.contains("0,5"),
        "{}",
        rejected.reason
    );
    assert_eq!(stock_milli(&pool, variant).await, 10_000, "la fracción no tocó el stock");
}

#[sqlx::test(migrations = "./migrations")]
async fn una_variante_sin_caja_rechaza_la_venta_y_se_reintenta_al_activarla(pool: PgPool) {
    let variant = seed(&pool, false).await;
    let frac = [(BARCODE, 500, PRICE, 0, 166_700)];
    let report = import_workday_sales_with(&pool, workday("e1", vec![sale(1, &frac)]), true)
        .await
        .unwrap();
    assert_eq!(report.imported.len(), 0);
    assert!(report.rejected[0].retryable);
    assert!(
        report.rejected[0].reason.contains("Panela")
            && report.rejected[0].reason.contains("activa «Caja»")
            && report.rejected[0].reason.contains("cantidad 0,5"),
        "{}",
        report.rejected[0].reason
    );
    assert_eq!(stock_milli(&pool, variant).await, 10_000);
    assert_eq!(count(&pool, "sales").await, 0);

    set_fractional(&pool, variant, true).await;
    let retry = retry_import_with(&pool, "movil-w1", "e1", true).await.unwrap();
    assert_eq!(retry.imported.len(), 1, "{:?}", retry.rejected);
    assert_eq!(stock_milli(&pool, variant).await, 9_500);
}

#[sqlx::test(migrations = "./migrations")]
async fn una_presentacion_solo_se_vende_en_cajas_enteras(pool: PgPool) {
    let variant = seed(&pool, true).await;
    sqlx::query(
        "INSERT INTO product_presentations (variant_id, name, kind, units, barcode, price)
         VALUES ($1, 'Caja x6', 'caja', 6, 'CAJA-6', 1800000)",
    )
    .bind(variant)
    .execute(&pool)
    .await
    .unwrap();
    let frac = [("CAJA-6", 500, 1_800_000, 0, 900_000)];
    let report = import_workday_sales_with(&pool, workday("e1", vec![sale(1, &frac)]), true)
        .await
        .unwrap();
    assert_eq!(report.imported.len(), 0);
    assert!(!report.rejected[0].retryable);
    assert!(
        report.rejected[0].reason.contains("«Caja x6» solo se vende en cajas enteras"),
        "{}",
        report.rejected[0].reason
    );
    // Entera sí: 2 cajas de 6 = 12 unidades.
    let whole = [("CAJA-6", 2000, 1_800_000, 0, 3_600_000)];
    let report = import_workday_sales_with(&pool, workday("e2", vec![sale(2, &whole)]), true)
        .await
        .unwrap();
    assert_eq!(report.imported.len(), 1, "{:?}", report.rejected);
    assert_eq!(stock_milli(&pool, variant).await, 10_000 - 12_000);
}

#[sqlx::test(migrations = "./migrations")]
async fn una_cantidad_mal_formada_nunca_se_ignora(pool: PgPool) {
    let variant = seed(&pool, true).await;
    for (n, bad) in [json!(0), json!(-5), json!(100_000_001), json!(0.5), json!("500")]
        .into_iter()
        .enumerate()
    {
        let mut one = sale(n as u32 + 1, &[(BARCODE, 500, PRICE, 0, 166_700)]);
        one["items"][0]["quantity_milli"] = bad.clone();
        let report = import_workday_sales_with(&pool, workday(&format!("e{n}"), vec![one]), true)
            .await
            .unwrap();
        assert_eq!(report.imported.len(), 0, "{bad}");
        assert!(
            report.rejected[0].reason.contains("no es válida (0,001 a 100 000)"),
            "{bad}: {}",
            report.rejected[0].reason
        );
        assert!(!report.rejected[0].retryable, "{bad}");
    }
    assert_eq!(stock_milli(&pool, variant).await, 10_000);
}

#[sqlx::test(migrations = "./migrations")]
async fn sin_cantidad_valida_se_conserva_el_rechazo_historico(pool: PgPool) {
    seed(&pool, true).await;
    let mut one = sale(1, &[(WHOLE_BARCODE, 1000, 100_000, 0, 100_000)]);
    one["items"][0]["quantity"] = json!(0); // centinela sin quantity_milli
    let report = import_workday_sales_with(&pool, workday("e1", vec![one]), true)
        .await
        .unwrap();
    assert!(report.rejected[0].reason.contains("cantidad positiva"));
}

// ----------------------------------------------------------------------------------------
// Idempotencia y «ya recibida»
// ----------------------------------------------------------------------------------------

#[sqlx::test(migrations = "./migrations")]
async fn reimportar_la_misma_jornada_fraccionaria_no_mueve_nada(pool: PgPool) {
    let variant = seed(&pool, true).await;
    let file = workday("e1", vec![sale(1, &[(BARCODE, 250, PRICE, 0, 83_300)])]);
    let first = import_workday_sales_with(&pool, file.clone(), true).await.unwrap();
    assert_eq!(first.imported.len(), 1, "{:?}", first.rejected);
    let (sales, moves, stock) = (
        count(&pool, "sales").await,
        count(&pool, "inventory_movements").await,
        stock_milli(&pool, variant).await,
    );
    let again = import_workday_sales_with(&pool, file, true).await.unwrap();
    assert!(again.replayed || again.imported.is_empty());
    assert_eq!(
        (count(&pool, "sales").await, count(&pool, "inventory_movements").await, stock_milli(&pool, variant).await),
        (sales, moves, stock)
    );
}

#[sqlx::test(migrations = "./migrations")]
async fn dos_jornadas_distintas_por_milesimas_no_se_toman_por_la_misma(pool: PgPool) {
    // Misma hora, mismo total (2.000 pesos) y misma cantidad techo en cada línea (1 y 1): sin
    // comparar milésimas la segunda se descartaría como «ya recibida».
    let price = 200_000;
    let variant = seed(&pool, true).await;
    let a = [(BARCODE, 500, price, 0, 100_000), (BARCODE, 500, price, 0, 100_000)];
    let b = [(BARCODE, 250, price, 0, 50_000), (BARCODE, 750, price, 0, 150_000)];
    let first = import_workday_sales_with(&pool, workday("ea", vec![sale(7, &a)]), true).await.unwrap();
    assert_eq!(first.imported.len(), 1, "{:?}", first.rejected);
    // Otro id de jornada y de venta con el mismo sufijo numérico y la misma hora.
    let mut second_sale = sale(7, &b);
    second_sale["id"] = json!("otro-7");
    second_sale["invoice"] = json!("W1-otro-7");
    let second = import_workday_sales_with(&pool, workday("eb", vec![second_sale]), true).await.unwrap();
    assert_eq!(second.imported.len(), 1, "{:?}", second.rejected);
    assert_eq!(stock_milli(&pool, variant).await, 10_000 - 1_000 - 1_000);
}

#[sqlx::test(migrations = "./migrations")]
async fn la_misma_venta_fraccionaria_en_otra_jornada_si_se_detecta(pool: PgPool) {
    let variant = seed(&pool, true).await;
    let line = [(BARCODE, 500, PRICE, 0, 166_700)];
    let first = import_workday_sales_with(&pool, workday("ea", vec![sale(7, &line)]), true).await.unwrap();
    assert_eq!(first.imported.len(), 1);
    let mut again = sale(7, &line);
    again["id"] = json!("otro-7");
    again["invoice"] = json!("W1-otro-7");
    let second = import_workday_sales_with(&pool, workday("eb", vec![again]), true).await.unwrap();
    assert_eq!(second.imported.len(), 0, "debe verse como ya recibida");
    assert_eq!(stock_milli(&pool, variant).await, 9_500, "no se descontó dos veces");
}

// ----------------------------------------------------------------------------------------
// Jornada vieja y escritor viejo
// ----------------------------------------------------------------------------------------

#[sqlx::test(migrations = "./migrations")]
async fn una_jornada_solo_de_enteros_queda_identica(pool: PgPool) {
    seed(&pool, true).await;
    let whole = [(WHOLE_BARCODE, 3000, 100_000, 0, 300_000)];
    let report = import_workday_sales(&pool, workday("e1", vec![sale(1, &whole)])).await.unwrap();
    assert_eq!(report.imported.len(), 1, "{:?}", report.rejected);
    let (q, qm, m): (i32, i64, i64) = sqlx::query_as(
        "SELECT si.quantity, si.quantity_milli, mv.quantity_milli
           FROM sale_items si JOIN inventory_movements mv ON mv.sale_id = si.sale_id",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!((q, qm, m), (3, 3000, 3000));
}

#[sqlx::test(migrations = "./migrations")]
async fn el_escritor_viejo_sigue_rechazado_en_una_variante_caja(pool: PgPool) {
    let variant = seed(&pool, true).await;
    let result = sqlx::query("UPDATE product_variants SET stock = 3 WHERE id = $1")
        .bind(variant)
        .execute(&pool)
        .await;
    assert!(result.is_err(), "un UPDATE de `stock` en una variante Caja debe fallar");
    assert!(result.unwrap_err().to_string().contains("Caja"));
}
