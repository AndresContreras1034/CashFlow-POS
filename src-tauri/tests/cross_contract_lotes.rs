//! M6 — prueba de contrato cruzada de LOTES (celular → PC).
//!
//! Un día de 346 ventas que el celular real parte en jornadas firmadas (`tests/data/cross/lotes/*.json`, generadas por
//! `wt-movil-m6/src/test/crossScenarioLotes.ts` con SQLite real, `closeWorkday` y la clave de prueba [7; 32]):
//!
//! | archivo      | contenido |
//! |--------------|-----------|
//! | `00-previo`  | cierre 1: 6 ventas (ids locales 1-6). L3 (id 3) se edita después; L4 (id 4) es un fiado que recibe un abono después |
//! | `01-lote-1`  | cierre 2, lote 1: ventas k=1..150 (id local 6+k); fiado k=5 con abono; k=40 con edición en línea |
//! | `02-lote-2`  | lote 2 (`-p2`): k=151..300; mixta k=170 con 2 abonos |
//! | `03-lote-3`  | lote 3 (`-p3`): k=301..340; fiado k=330 con abono; y, ÚLTIMO lote: informe de devolución sobre k=20 (lote 1), edición de L3 (cierre 1) y abono de L4 (cierre 1) |
//! | `04-vieja`   | una venta del 1-mar-2026 (id local 347) en su propia jornada: solo la usa la prueba de H-09 |
//!
//! Las cuatro jornadas llevan la misma visita por tienda (A=`TDA:12`, B=`TDA:13`).
//!
//! Regenerar los inventarios que lee el celular: `CROSS_FIXTURES_OUT=<celular>/src/test/cross-fixtures/pc-a-movil node scripts/probar-bd.mjs --test cross_contract_lotes`.

use std::path::PathBuf;

use pos_lib::modules::sales::workday_devices::{self, PairDeviceDto};
use pos_lib::modules::sales::workday_import::{import_workday_sales, WorkdaySalesImportReport};
use serde_json::Value;
use sqlx::PgPool;

const GOM: &str = "7700000000043";
const CHO: &str = "7700000000050";
const DEVICE: &str = "movil-w1";
const REPORT_ID: &str = "00000000-0000-4000-9000-000000000101";
const FILES: [&str; 4] = ["00-previo", "01-lote-1", "02-lote-2", "03-lote-3"];

fn load(name: &str) -> Value {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(format!("tests/data/cross/lotes/{name}.json"));
    serde_json::from_str(&std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))).unwrap()
}

fn payload_of(name: &str) -> Value {
    serde_json::from_str(load(name)["payload"].as_str().unwrap()).unwrap()
}

async fn seed(pool: &PgPool) {
    sqlx::query("UPDATE app_settings SET tax_rate_bps = 1900 WHERE id = 1").execute(pool).await.unwrap();
    for (id, name) in [(12, "La Esquina"), (13, "Mini Mercado Sol")] {
        sqlx::query("INSERT INTO customers (id, name) VALUES ($1, $2)").bind(id).bind(name).execute(pool).await.unwrap();
    }
    let category: i32 = sqlx::query_scalar("INSERT INTO categories (name) VALUES ('dulces') RETURNING id").fetch_one(pool).await.unwrap();
    for (barcode, name, price) in [(GOM, "Gomitas 80 g", 300_000_i64), (CHO, "Chocolatina", 100_000)] {
        let product: i32 = sqlx::query_scalar("INSERT INTO products (category_id, name) VALUES ($1, $2) RETURNING id")
            .bind(category)
            .bind(name)
            .fetch_one(pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO product_variants (product_id, attributes, barcode, price, stock, allow_negative)
             VALUES ($1, '{}'::jsonb, $2, $3, 2000, TRUE)",
        )
        .bind(product)
        .bind(barcode)
        .bind(price)
        .execute(pool)
        .await
        .unwrap();
    }
    workday_devices::set_require_signature(pool, true).await.unwrap();
    let inspection = workday_devices::inspect(pool, load("00-previo")).await.unwrap();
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
    let report = import_workday_sales(pool, load(name)).await.unwrap_or_else(|e| panic!("{name}: {e}"));
    assert!(report.signed, "{name} debe llegar firmada");
    report
}

async fn count(pool: &PgPool, table: &str) -> i64 {
    sqlx::query_scalar(&format!("SELECT COUNT(*) FROM {table}")).fetch_one(pool).await.unwrap()
}

async fn stock(pool: &PgPool, barcode: &str) -> i32 {
    sqlx::query_scalar("SELECT stock FROM product_variants WHERE barcode = $1").bind(barcode).fetch_one(pool).await.unwrap()
}

async fn sale_pk(pool: &PgPool, local: i64) -> Option<i32> {
    sqlx::query_scalar("SELECT sale_id FROM imported_workday_sales WHERE device_id = $1 AND source_local_id = $2")
        .bind(DEVICE)
        .bind(local)
        .fetch_optional(pool)
        .await
        .unwrap()
}

async fn sale_total(pool: &PgPool, local: i64) -> i64 {
    sqlx::query_scalar(
        "SELECT s.total FROM sales s JOIN imported_workday_sales i ON i.sale_id = s.id WHERE i.device_id = $1 AND i.source_local_id = $2",
    )
    .bind(DEVICE)
    .bind(local)
    .fetch_one(pool)
    .await
    .unwrap()
}

/// (total del fiado, abonado activo, estado) del fiado de la venta local `local`.
async fn fiado_of(pool: &PgPool, local: i64) -> (i64, i64, String) {
    sqlx::query_as(
        "SELECT f.total,
                COALESCE((SELECT SUM(p.amount) FROM fiado_payments p WHERE p.fiado_id = f.id AND p.status = 'active'), 0)::bigint,
                f.status
           FROM fiados f JOIN imported_workday_sales i ON i.device_id = f.device_id AND i.source_sale_id = f.source_sale_id
          WHERE i.device_id = $1 AND i.source_local_id = $2",
    )
    .bind(DEVICE)
    .bind(local)
    .fetch_one(pool)
    .await
    .unwrap_or_else(|e| panic!("fiado de la venta {local}: {e}"))
}

async fn report_link(pool: &PgPool) -> Option<(String, Option<i32>)> {
    sqlx::query_as("SELECT sale_link, sale_id FROM seller_return_reports WHERE report_id = $1::uuid")
        .bind(REPORT_ID)
        .fetch_optional(pool)
        .await
        .unwrap()
}

fn edit_id() -> String {
    payload_of("03-lote-3")["saleEdits"][0]["id"].as_str().unwrap().to_string()
}

async fn edit_status(pool: &PgPool) -> Option<String> {
    sqlx::query_scalar("SELECT status FROM mobile_sale_edits WHERE device_id = $1 AND edit_id = $2")
        .bind(DEVICE)
        .bind(edit_id())
        .fetch_optional(pool)
        .await
        .unwrap()
}

/// Lo que vendió el celular, calculado a mano del escenario (no de los archivos): (total, gomitas, chocolatinas).
/// k=40 cuenta ya editada (3 → 2 gomitas); L3 también (4 → 2).
fn expected_k(k: i64) -> (i64, i32, i32) {
    match k {
        5 => (600_000, 2, 0),
        20 => (900_000, 3, 0),
        40 => (600_000, 2, 0),
        170 => (900_000, 3, 0),
        330 => (300_000, 0, 3),
        k if k % 7 == 0 => (200_000, 0, 2),
        _ => (300_000, 1, 0),
    }
}

fn expected_totals() -> (i64, i32, i32) {
    // Cierre 1: L1 300 000 · L2 300 000 · L3 (4 → 2 gomitas) 600 000 · L4 fiado 2 gomitas 600 000 · L5 300 000 · L6 2 choc. 200 000.
    let (mut total, mut gom, mut cho) = (300_000 + 300_000 + 600_000 + 600_000 + 300_000 + 200_000, 1 + 1 + 2 + 2 + 1, 2);
    for k in 1..=340 {
        let (t, g, c) = expected_k(k);
        total += t;
        gom += g;
        cho += c;
    }
    (total, gom, cho)
}

/// Estado de la base que debe ser IDÉNTICO sin importar el orden ni las repeticiones.
async fn snapshot(pool: &PgPool) -> Vec<i64> {
    let mut out = Vec::new();
    for table in [
        "sales", "sale_items", "sale_payments", "imported_workday_sales", "fiados", "fiado_payments", "inventory_movements",
        "workday_visits", "seller_return_reports", "mobile_sale_edits",
    ] {
        out.push(count(pool, table).await);
    }
    out.push(sqlx::query_scalar("SELECT COALESCE(SUM(total), 0)::bigint FROM sales").fetch_one(pool).await.unwrap());
    out.push(sqlx::query_scalar("SELECT COALESCE(SUM(amount), 0)::bigint FROM sale_payments").fetch_one(pool).await.unwrap());
    out.push(sqlx::query_scalar("SELECT COALESCE(SUM(amount), 0)::bigint FROM fiado_payments WHERE status = 'active'").fetch_one(pool).await.unwrap());
    out.push(stock(pool, GOM).await as i64);
    out.push(stock(pool, CHO).await as i64);
    out
}

/// Todo lo que el contrato promete cuando ya llegaron las 4 jornadas (en el orden que sea).
async fn assert_final(pool: &PgPool, label: &str) {
    let (total, gom, cho) = expected_totals();
    assert_eq!(count(pool, "imported_workday_sales").await, 346, "{label}: 346 ventas, ni una menos ni repetida");
    assert_eq!(count(pool, "sales").await, 346, "{label}");
    assert_eq!(sqlx::query_scalar::<_, i64>("SELECT SUM(total)::bigint FROM sales").fetch_one(pool).await.unwrap(), total, "{label}: total vendido exacto");
    assert_eq!((stock(pool, GOM).await, stock(pool, CHO).await), (2000 - gom, 2000 - cho), "{label}: existencias exactas");
    // Ids locales 1..=346 sin huecos.
    let locals: Vec<i64> = sqlx::query_scalar("SELECT source_local_id FROM imported_workday_sales ORDER BY 1").fetch_all(pool).await.unwrap();
    assert_eq!(locals, (1..=346).collect::<Vec<i64>>(), "{label}");
    // Cada venta, con su total exacto (muestra amplia: los bordes de lote y las especiales).
    for k in [1, 5, 20, 40, 150, 151, 170, 300, 301, 330, 340] {
        assert_eq!(sale_total(pool, 6 + k).await, expected_k(k).0, "{label}: venta k={k}");
    }
    assert_eq!(sale_total(pool, 3).await, 600_000, "{label}: L3 editada (4 → 2 gomitas)");
    // El pago de la venta editada es el total nuevo; los pagos + fiados cuadran con el total vendido.
    let paid: i64 = sqlx::query_scalar("SELECT SUM(amount)::bigint FROM sale_payments").fetch_one(pool).await.unwrap();
    assert_eq!(paid + 2_100_000, total, "{label}: pagos + fiados = ventas");
    // Fiados: 4 (L4, k=5, k=170, k=330) con sus abonos exactos y ninguno duplicado.
    assert_eq!(count(pool, "fiados").await, 4, "{label}");
    assert_eq!((fiado_of(pool, 4).await.0, fiado_of(pool, 4).await.1), (600_000, 100_000), "{label}: abono del fiado previo (llegó en el último lote)");
    assert_eq!((fiado_of(pool, 11).await.0, fiado_of(pool, 11).await.1), (600_000, 200_000), "{label}: fiado del lote 1");
    assert_eq!((fiado_of(pool, 176).await.0, fiado_of(pool, 176).await.1), (600_000, 150_000), "{label}: fiado del lote 2 (2 abonos)");
    let settled = fiado_of(pool, 336).await;
    assert_eq!((settled.0, settled.1), (300_000, 300_000), "{label}: fiado del lote 3 saldado");
    assert_eq!(count(pool, "fiado_payments").await, 5, "{label}: 5 abonos, una vez cada uno");
    assert_eq!(count(pool, "fiado_import_rejections").await, 0, "{label}: nada rechazado definitivamente");
    // Edición de L3 (cierre 1, viaja en el último lote): aplicada, una vez.
    assert_eq!(edit_status(pool).await.as_deref(), Some("applied"), "{label}");
    // Informe sobre k=20 (lote 1, viaja en el último): vinculado a la venta correcta.
    let link = report_link(pool).await.unwrap_or_else(|| panic!("{label}: el informe no existe"));
    assert_eq!((link.0.as_str(), link.1), ("linked", sale_pk(pool, 26).await), "{label}");
    assert_eq!(count(pool, "seller_return_reports").await, 1, "{label}");
    // La visita de cada tienda es UNA sola aunque llegue en 4 jornadas.
    assert_eq!(count(pool, "workday_visits").await, 2, "{label}: la visita no se duplica");
}

#[sqlx::test(migrations = "./migrations")]
async fn lotes_in_order_import_everything_exactly(pool: PgPool) {
    seed(&pool).await;
    let mut sizes = Vec::new();
    for name in FILES {
        let out = import(&pool, name).await;
        assert_eq!(out.rejected, vec![], "{name}: {:?}", out.rejected);
        assert_eq!(out.credit.rejected, vec![], "{name}: {:?}", out.credit.rejected);
        sizes.push(out.imported.len());
    }
    assert_eq!(sizes, vec![6, 150, 150, 40]);
    assert_final(&pool, "en orden").await;
    // Los lotes llevan su sufijo: los tres shift.id y export_id son distintos.
    let shifts: Vec<String> = FILES[1..].iter().map(|f| payload_of(f)["shift"]["id"].as_str().unwrap().to_string()).collect();
    assert!(shifts[1].ends_with("-p2") && shifts[2].ends_with("-p3") && !shifts[0].contains("-p"), "{shifts:?}");
}

#[sqlx::test(migrations = "./migrations")]
async fn lotes_in_reverse_order_leave_pending_and_resolve_when_the_sale_arrives(pool: PgPool) {
    seed(&pool).await;
    // 1. Primero el ÚLTIMO lote: lleva el informe (de k=20), la edición (de L3) y el abono (de L4); ninguna de esas ventas ha llegado.
    let last = import(&pool, "03-lote-3").await;
    assert_eq!(last.imported.len(), 40);
    assert_eq!(report_link(&pool).await, Some(("pending".to_string(), None)), "el informe espera a su venta (lote 1)");
    assert_eq!(edit_status(&pool).await.as_deref(), Some("orphan"), "la edición espera a su venta (cierre 1)");
    assert_eq!(last.sale_edits.orphan, 1, "{:?}", last.sale_edits);
    // El abono de L4 (fiado del cierre 1) tampoco tiene fiado todavía; el del fiado propio del lote 3 sí entra.
    assert_eq!(fiado_of(&pool, 336).await.1, 300_000);
    assert_eq!(count(&pool, "fiado_payments").await, 1);
    assert_eq!(last.credit.rejected.len(), 1, "{:?}", last.credit.rejected);
    assert!(last.credit.rejected[0].2.contains("no se ha recibido"), "{:?}", last.credit.rejected);
    assert_eq!(count(&pool, "fiado_import_rejections").await, 1, "queda pendiente, no perdido");
    // 2. Lote 2 y lote 1 (otra vez en desorden), y se reenvía un lote a mitad de camino.
    import(&pool, "02-lote-2").await;
    let again = import_workday_sales(&pool, load("03-lote-3")).await.unwrap();
    assert!(again.replayed);
    assert_eq!(edit_status(&pool).await.as_deref(), Some("orphan"), "reenviar el último lote no resuelve nada solo");
    import(&pool, "01-lote-1").await;
    assert_eq!(report_link(&pool).await.map(|l| l.0), Some("linked".to_string()), "al llegar el lote 1 el informe se vincula solo");
    assert_eq!(edit_status(&pool).await.as_deref(), Some("orphan"), "L3 sigue sin llegar");
    // 3. Por último llega el cierre 1: la edición se aplica sola y el abono de L4 queda registrado.
    let first = import(&pool, "00-previo").await;
    assert_eq!(first.credit.payments.stored, 1, "el abono pendiente se aplica al llegar su fiado: {:?}", first.credit);
    assert!(first.credit.warnings.iter().any(|w| w.2.contains("abono pendiente aplicado")), "{:?}", first.credit.warnings);
    assert_final(&pool, "orden inverso").await;
}

#[sqlx::test(migrations = "./migrations")]
async fn lotes_shuffled_and_repeated_end_in_the_same_state_as_in_order(pool: PgPool) {
    // Referencia: el estado en orden, en esta misma base de pruebas copiada a mano (se compara contra una segunda corrida).
    seed(&pool).await;
    for name in ["02-lote-2", "00-previo", "03-lote-3", "02-lote-2", "01-lote-1", "00-previo", "03-lote-3", "01-lote-1"] {
        import_workday_sales(&pool, load(name)).await.unwrap_or_else(|e| panic!("{name}: {e}"));
    }
    assert_final(&pool, "desordenado y repetido").await;
}

#[sqlx::test(migrations = "./migrations")]
async fn reimporting_any_lote_is_idempotent(pool: PgPool) {
    seed(&pool).await;
    for name in FILES {
        import(&pool, name).await;
    }
    let before = snapshot(&pool).await;
    for name in ["02-lote-2", "03-lote-3", "00-previo", "01-lote-1", "03-lote-3"] {
        let again = import_workday_sales(&pool, load(name)).await.unwrap();
        assert!(again.replayed, "{name}");
        assert_eq!(snapshot(&pool).await, before, "{name}: reimportar no cambia nada");
    }
    assert_final(&pool, "tras reimportar").await;
}

// ───────────────────────── H-09: lo que el PC publica cuando hay jornadas viejas (para el celular) ─────────────────────────

/// Inventario real del PC con los 4 archivos importados. Con `CROSS_FIXTURES_OUT=<carpeta>` se guarda para que el
/// celular lo lea con su parser y su base reales (`src/test/crossContract.lotes.agenda.test.ts` del celular).
#[sqlx::test(migrations = "./migrations")]
async fn inventory_publishes_applied_before_only_when_old_workdays_were_left_out_of_the_window(pool: PgPool) {
    seed(&pool).await;
    for name in FILES.into_iter().chain(["04-vieja"]) {
        import(&pool, name).await;
    }
    let out = std::env::var_os("CROSS_FIXTURES_OUT").map(PathBuf::from);
    let save = |name: &str, value: &Value| {
        if let Some(dir) = &out {
            std::fs::create_dir_all(dir).unwrap();
            std::fs::write(dir.join(name), serde_json::to_string_pretty(value).unwrap() + "\n").unwrap();
        }
    };
    let shift = |name: &str| payload_of(name)["shift"]["id"].as_str().unwrap().to_string();

    // Todo reciente: las 4 jornadas dentro de la ventana y SIN `applied_before` (el archivo queda como el de un PC viejo).
    let recent = serde_json::to_value(pos_lib::modules::sales::workday_import::inventory_snapshot(&pool).await.unwrap()).unwrap();
    assert!(recent.get("applied_before").is_none(), "{recent}");
    assert_eq!(recent["applied_shift_ids"].as_array().unwrap().len(), 5);
    save("inventario-lotes-sin-marca.json", &recent);

    // La jornada vieja (1-mar) se recibió hace 200 días: sale de la ventana de 120 y aparece la marca de agua.
    sqlx::query("UPDATE workday_sales_imports SET created_at = NOW() - INTERVAL '200 days' WHERE shift_id = $1")
        .bind(shift("04-vieja"))
        .execute(&pool)
        .await
        .unwrap();
    let old = serde_json::to_value(pos_lib::modules::sales::workday_import::inventory_snapshot(&pool).await.unwrap()).unwrap();
    let expected: String = sqlx::query_scalar("SELECT to_char((NOW() - INTERVAL '120 days') AT TIME ZONE 'America/Bogota', 'YYYY-MM-DD')")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(old["applied_before"], expected.as_str());
    let listed: Vec<String> = old["applied_shift_ids"].as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect();
    assert_eq!(listed, FILES.iter().map(|f| shift(f)).collect::<Vec<_>>(), "solo las recientes (los lotes con su sufijo -p2/-p3)");
    save("inventario-lotes-con-marca.json", &old);
}
