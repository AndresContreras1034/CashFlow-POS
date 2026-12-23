//! M5 — prueba de contrato cruzada celular ↔ PC.
//!
//! Las jornadas de `tests/data/cross/*.json` las GENERÓ el código real del celular
//! (`wt-movil-m5/src/test/crossContract.generate.test.ts`: base SQLite real, `closeWorkday`, firmadas con la
//! clave de prueba [7; 32], nunca claves reales). Aquí el código real del PC las importa contra una base
//! desechable y se comprueban valores exactos (totales, stock, fiado, estados). Lo que el PC publica
//! (`agenda.json`, inventario) se guarda con `CROSS_FIXTURES_OUT=<carpeta>` para que el celular lo lea con su
//! parser real (`src/test/crossContract.agenda.test.ts` en el celular).
//!
//! Nombres de las ventas del celular (id local): S1=1 pagada sin método · S2=2 mixta · S3=3 toda fiada ·
//! S4=4 con método (tarjeta) · S5=5 · S6=6 · S7=7 · S9=8 · S8=9 (llega tarde al PC) · S10=10 · S11=11 · S12=12.

use std::path::PathBuf;

use ed25519_dalek::{Signer, SigningKey};
use pos_lib::modules::agenda::publish;
use pos_lib::modules::sales::sale_edits::service as edits;
use pos_lib::modules::sales::workday_devices::{self, PairDeviceDto};
use pos_lib::modules::sales::workday_import::{
    import_workday_sales, inventory_snapshot, WorkdayImportError, WorkdaySalesImportReport,
};
use pos_lib::modules::seller_reports::money::{self, MoneyReturnDto};
use pos_lib::modules::seller_reports::service as reports;
use pos_lib::modules::seller_reports::validation::{self, ItemQty, ValidateDto};
use serde_json::{json, Value};
use sqlx::PgPool;

const GOM: &str = "7700000000043";
const CHO: &str = "7700000000050";
const DEVICE: &str = "movil-w1";
const SHIFT_PREFIX: &str = "sale-shift-w1-20261221-20261221170000-";

fn data_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/data/cross")
}

/// Un archivo del celular: puede ser un sobre firmado o `{ "workdays": [sobres] }`.
fn load(name: &str) -> Vec<Value> {
    let path = data_dir().join(format!("{name}.json"));
    let text = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    let value: Value = serde_json::from_str(&text).unwrap();
    match value.get("workdays").and_then(Value::as_array) {
        Some(list) => list.clone(),
        None => vec![value],
    }
}

fn payload_of(envelope: &Value) -> Value {
    serde_json::from_str(envelope["payload"].as_str().unwrap()).unwrap()
}

/// Firma con la semilla de prueba [7; 32] (la misma del celular y de `workday_signing.rs`).
fn sign_payload(payload_text: &str) -> Value {
    let key = SigningKey::from_bytes(&[7; 32]);
    json!({
        "format": "cashflow-signed-workday", "format_version": 1, "algorithm": "ed25519",
        "public_key": hex::encode(key.verifying_key().to_bytes()),
        "signature": hex::encode(key.sign(payload_text.as_bytes()).to_bytes()),
        "payload": payload_text,
    })
}

async fn seed(pool: &PgPool) {
    sqlx::query("UPDATE app_settings SET tax_rate_bps = 1900 WHERE id = 1").execute(pool).await.unwrap();
    // Las tiendas de la ruta (`TDA:12`, `TDA:13`) existen en el PC: H-18 ya no deja pasar una venta sin cliente.
    for (id, name) in [(12, "La Esquina"), (13, "Mini Mercado Sol")] {
        sqlx::query("INSERT INTO customers (id, name) VALUES ($1, $2)").bind(id).bind(name).execute(pool).await.unwrap();
    }
    let category: i32 = sqlx::query_scalar("INSERT INTO categories (name) VALUES ('dulces') RETURNING id")
        .fetch_one(pool)
        .await
        .unwrap();
    for (barcode, name, price) in [(GOM, "Gomitas 80 g", 300_000_i64), (CHO, "Chocolatina", 100_000)] {
        let product: i32 = sqlx::query_scalar("INSERT INTO products (category_id, name) VALUES ($1, $2) RETURNING id")
            .bind(category)
            .bind(name)
            .fetch_one(pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO product_variants (product_id, attributes, barcode, price, stock, allow_negative)
             VALUES ($1, '{}'::jsonb, $2, $3, 200, TRUE)",
        )
        .bind(product)
        .bind(barcode)
        .bind(price)
        .execute(pool)
        .await
        .unwrap();
    }
}

/// Exige firma y vincula el celular de prueba, como hace el administrador la primera vez.
async fn pair(pool: &PgPool) {
    workday_devices::set_require_signature(pool, true).await.unwrap();
    let first = load("01-ventas").remove(0);
    let inspection = workday_devices::inspect(pool, first).await.unwrap();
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
    let mut days = load(name);
    assert_eq!(days.len(), 1, "{name}: un cierre por archivo");
    let report = import_workday_sales(pool, days.remove(0)).await.unwrap_or_else(|e| panic!("{name}: {e}"));
    assert!(report.signed, "{name} debe llegar firmada");
    report
}

async fn stock(pool: &PgPool, barcode: &str) -> i32 {
    sqlx::query_scalar("SELECT stock FROM product_variants WHERE barcode = $1")
        .bind(barcode)
        .fetch_one(pool)
        .await
        .unwrap()
}

async fn count(pool: &PgPool, table: &str) -> i64 {
    sqlx::query_scalar(&format!("SELECT COUNT(*) FROM {table}")).fetch_one(pool).await.unwrap()
}

fn sold(local: i64) -> String {
    format!("{SHIFT_PREFIX}{local}")
}

/// (método, método_source, importe) de los pagos de una venta importada.
async fn payments(pool: &PgPool, local: i64) -> Vec<(String, String, i64)> {
    sqlx::query_as(
        "SELECT p.method::text, p.method_source, p.amount
           FROM sale_payments p JOIN imported_workday_sales i ON i.sale_id = p.sale_id
          WHERE i.source_sale_id = $1 ORDER BY p.id",
    )
    .bind(sold(local))
    .fetch_all(pool)
    .await
    .unwrap()
}

/// (total, estado, vencimiento) del fiado de una venta.
async fn credit_of(pool: &PgPool, local: i64) -> Option<(i64, String, Option<String>)> {
    sqlx::query_as(
        "SELECT f.total, f.status, f.due_date::text FROM fiados f
           JOIN imported_workday_sales i ON i.device_id = f.device_id AND i.source_sale_id = f.source_sale_id
          WHERE i.device_id = $1 AND i.source_local_id = $2",
    )
    .bind(DEVICE)
    .bind(local)
    .fetch_optional(pool)
        .await
        .unwrap()
}

async fn sale_total(pool: &PgPool, local: i64) -> i64 {
    sqlx::query_scalar(
        "SELECT s.total FROM sales s JOIN imported_workday_sales i ON i.sale_id = s.id
          WHERE i.device_id = $1 AND i.source_local_id = $2",
    )
    .bind(DEVICE)
    .bind(local)
    .fetch_one(pool)
    .await
    .unwrap()
}

async fn sale_pk(pool: &PgPool, local: i64) -> i32 {
    sqlx::query_scalar("SELECT sale_id FROM imported_workday_sales WHERE device_id = $1 AND source_local_id = $2")
        .bind(DEVICE)
        .bind(local)
        .fetch_one(pool)
        .await
        .unwrap()
}

async fn sale_qty(pool: &PgPool, local: i64) -> i64 {
    sqlx::query_scalar("SELECT COALESCE(SUM(quantity), 0)::bigint FROM sale_items WHERE sale_id = $1")
        .bind(sale_pk(pool, local).await)
        .fetch_one(pool)
        .await
        .unwrap()
}

// ───────────────────────────── A1: ventas, fiado, abono, visitas ─────────────────────────────

#[sqlx::test(migrations = "./migrations")]
async fn phone_sales_credit_payments_and_visits_import_with_exact_values(pool: PgPool) {
    seed(&pool).await;
    pair(&pool).await;

    // Archivo 01: 8 ventas (pagada sin método, mixta, toda fiada, con método…).
    let first = import(&pool, "01-ventas").await;
    assert_eq!(first.rejected, vec![], "{first:?}");
    assert_eq!(first.imported.len(), 8);
    assert_eq!((first.credit.credits.received, first.credit.credits.stored), (2, 2), "{:?}", first.credit);
    assert_eq!(first.credit.rejected, vec![]);

    // Totales exactos: lo que el celular calculó es lo que guarda el PC (el IVA lo calcula el servidor, incluido).
    let expected = [(1, 3_000_000), (2, 6_000_000), (3, 1_000_000), (4, 1_500_000), (5, 3_000_000), (6, 1_200_000), (7, 3_000_000), (8, 3_000_000)];
    for (local, total) in expected {
        assert_eq!(sale_total(&pool, local).await, total, "venta {local}");
    }
    let sum: i64 = sqlx::query_scalar("SELECT SUM(total)::bigint FROM sales").fetch_one(&pool).await.unwrap();
    assert_eq!(sum, 21_700_000, "igual al summary.sales_total del archivo");
    let tax: i64 = sqlx::query_scalar("SELECT SUM(tax)::bigint FROM sales").fetch_one(&pool).await.unwrap();
    assert!(tax > 0, "el PC calcula el IVA incluido aunque el celular mande tax = 0");

    // Stock: 200 − (10 + 20 + 5 + 10 + 4 + 10 + 10) = 131 gomitas; 200 − 10 = 190 chocolatinas.
    assert_eq!((stock(&pool, GOM).await, stock(&pool, CHO).await), (131, 190));

    // Pagado sin método → efectivo `default`; con método → `explicit`; mixta → solo lo pagado; toda fiada → sin pagos.
    assert_eq!(payments(&pool, 1).await, vec![("cash".into(), "default".into(), 3_000_000)]);
    assert_eq!(payments(&pool, 4).await, vec![("card".into(), "explicit".into(), 1_500_000)]);
    assert_eq!(payments(&pool, 2).await, vec![("cash".into(), "default".into(), 4_000_000)]);
    assert_eq!(payments(&pool, 3).await, vec![]);

    // Fiado: mixta 2.000.000 (vence 31-dic) y toda fiada 1.000.000; pagado + fiado = total en cada una.
    assert_eq!(credit_of(&pool, 2).await, Some((2_000_000, "active".into(), Some("2026-12-31".into()))));
    assert_eq!(credit_of(&pool, 3).await, Some((1_000_000, "active".into(), Some("2026-12-28".into()))));
    assert_eq!(credit_of(&pool, 1).await, None, "la pagada no genera fiado");

    // local_id estable: el PC lo guardó tal cual.
    let locals: Vec<i64> = sqlx::query_scalar("SELECT source_local_id FROM imported_workday_sales ORDER BY 1")
        .fetch_all(&pool)
        .await
        .unwrap();
    assert_eq!(locals, (1..=8).collect::<Vec<i64>>());

    // Reimportar la misma jornada es idempotente: nada cambia.
    let tables = ["sales", "sale_items", "sale_payments", "imported_workday_sales", "fiados", "inventory_movements", "workday_visits"];
    let mut before = Vec::new();
    for table in tables {
        before.push(count(&pool, table).await);
    }
    let again = import_workday_sales(&pool, load("01-ventas").remove(0)).await.unwrap();
    assert!(again.replayed);
    for (table, expected) in tables.iter().zip(before) {
        assert_eq!(count(&pool, table).await, expected, "{table}");
    }
    assert_eq!((stock(&pool, GOM).await, stock(&pool, CHO).await), (131, 190));

    // Abono (08) al fiado de la mixta: 2.000.000 − 1.000.000 = 1.000.000, una sola vez aunque se reenvíe.
    let abono = import(&pool, "08-abono").await;
    assert_eq!((abono.credit.payments.received, abono.credit.payments.stored), (1, 1), "{:?}", abono.credit);
    assert_eq!(abono.credit.rejected, vec![]);
    let paid = |pool: PgPool| async move {
        sqlx::query_scalar::<_, i64>(
            "SELECT COALESCE(SUM(p.amount), 0)::bigint FROM fiado_payments p JOIN fiados f ON f.id = p.fiado_id
              WHERE f.source_sale_id = $1 AND p.status = 'active'",
        )
        .bind(sold(2))
        .fetch_one(&pool)
        .await
        .unwrap()
    };
    assert_eq!(paid(pool.clone()).await, 1_000_000);
    let replay = import_workday_sales(&pool, load("08-abono").remove(0)).await.unwrap();
    assert!(replay.replayed);
    assert_eq!(paid(pool.clone()).await, 1_000_000);

    // H-06: la misma llegada en dos jornadas del mismo día → UNA visita (mismo visit_id) y dos ventas.
    let visits_before = count(&pool, "workday_visits").await;
    let a = import(&pool, "09-visita-a").await;
    let b = import(&pool, "10-visita-b").await;
    assert_eq!((a.rejected.len(), b.rejected.len()), (0, 0));
    assert_eq!(count(&pool, "workday_visits").await, visits_before + 1, "la visita no se duplica");
    assert_eq!((stock(&pool, GOM).await, stock(&pool, CHO).await), (130, 188));
}

// ───────────────────────────── A2: devoluciones atribuidas y regret ─────────────────────────────

#[sqlx::test(migrations = "./migrations")]
async fn phone_return_reports_link_attribute_and_validate(pool: PgPool) {
    seed(&pool).await;
    pair(&pool).await;
    import(&pool, "01-ventas").await;
    // Archivo del APK ANTERIOR a M5 (generado por el celular de ese momento): 6 informes. La nota con «<» (D-01) se
    // sanea y entra; el de cantidad > 10 000 (D-02) se queda sin ninguna línea válida y se rechaza con su motivo.
    let outcome = import(&pool, "apk-anterior/03-devoluciones").await;
    assert_eq!((outcome.return_reports.received, outcome.return_reports.stored), (6, 5), "{:?}", outcome.return_reports);
    assert_eq!(outcome.return_reports.rejected.len(), 1, "{:?}", outcome.return_reports.rejected);
    assert!(outcome.return_reports.rejected[0].reason.contains("15000"), "{:?}", outcome.return_reports.rejected);

    let id = |n: u32| format!("00000000-0000-4000-9000-{n:012}");
    let get = |n: u32| {
        let pool = pool.clone();
        let id = id(n);
        async move {
            let pk: i64 = sqlx::query_scalar("SELECT id FROM seller_return_reports WHERE report_id = $1::uuid")
                .bind(&id)
                .fetch_one(&pool)
                .await
                .unwrap();
            reports::get(&pool, pk).await.unwrap()
        }
    };

    // Vinculada (regret → venta 6) y vinculada (devolución → venta 2): tienda, fecha y total coinciden.
    let regret = get(1).await;
    assert_eq!((regret.kind.as_str(), regret.reason_code.as_str(), regret.sale_link.as_str()), ("regret", "regret", "linked"));
    assert_eq!(regret.sale_id, Some(sale_pk(&pool, 6).await));
    assert_eq!(regret.items.0[0].sold_qty, Some(4));
    let damaged_s2 = get(4).await;
    assert_eq!((damaged_s2.sale_link.as_str(), damaged_s2.sale_local_id), ("linked", Some(2)));
    assert_eq!(damaged_s2.items.0[0].sold_qty, Some(20));
    // Sin venta: queda sin vincular (`none`).
    assert_eq!(get(2).await.sale_link, "none");
    // La venta 9 (S8) todavía no llegó: queda `pending`.
    let pending = get(3).await;
    assert_eq!((pending.sale_link.as_str(), pending.sale_id), ("pending", None));

    // Llega la venta atrasada (02): el informe pendiente se vincula solo, con la venta correcta.
    import(&pool, "02-venta-huerfana").await;
    let linked = get(3).await;
    assert_eq!(linked.sale_link, "linked", "la tienda del informe («13») debe cuadrar con la de la venta («TDA:13»)");
    assert_eq!(linked.sale_id, Some(sale_pk(&pool, 9).await));
    assert_eq!(linked.items.0[0].sold_qty, Some(6));
    assert_eq!((stock(&pool, GOM).await, stock(&pool, CHO).await), (131, 184));

    // Administrador: acepta el regret (stock +2), devuelve el dinero SIN subir el stock otra vez.
    let done = validation::validate(
        &pool,
        regret.id,
        ValidateDto { decision: "accepted".into(), performed_by: Some("andres".into()), ..Default::default() },
    )
    .await
    .unwrap();
    assert_eq!((done.validation_status.as_str(), done.stock_applied), ("accepted", true));
    assert_eq!(stock(&pool, GOM).await, 133);
    money::return_money(&pool, regret.id, MoneyReturnDto { performed_by: Some("andres".into()), ..Default::default() })
        .await
        .unwrap();
    assert_eq!(stock(&pool, GOM).await, 133, "devolver el dinero no repone el stock dos veces");
    let money_total: i64 = sqlx::query_scalar("SELECT COALESCE(SUM(total_value), 0)::bigint FROM sale_returns").fetch_one(&pool).await.unwrap();
    assert_eq!(money_total, 2 * 300_000, "2 gomitas a $3.000");

    // Ajustada: pidió 4 y acepta 3 → stock +3. Rechazada: no cambia nada.
    let adjusted = ValidateDto {
        decision: "adjusted".into(),
        items: vec![ItemQty { item_id: damaged_s2.items.0[0].id.unwrap(), accepted_qty: 3 }],
        note: Some("Una estaba abierta".into()),
        ..Default::default()
    };
    assert_eq!(validation::validate(&pool, damaged_s2.id, adjusted).await.unwrap().validation_status, "adjusted");
    assert_eq!(stock(&pool, GOM).await, 136);
    let no_sale = get(2).await;
    let rejected = ValidateDto { decision: "rejected".into(), note: Some("No la recibimos".into()), ..Default::default() };
    assert_eq!(validation::validate(&pool, no_sale.id, rejected).await.unwrap().validation_status, "rejected");
    assert_eq!(stock(&pool, CHO).await, 184);

    // Reimportar la jornada de devoluciones no duplica informes ni rechazos.
    let again = import_workday_sales(&pool, load("apk-anterior/03-devoluciones").remove(0)).await.unwrap();
    assert!(again.replayed);
    assert_eq!(count(&pool, "seller_return_reports").await, 5);
    assert_eq!(count(&pool, "seller_return_report_rejections").await, 1);
}

// ───────────────────────── A3 + B: ediciones, decisiones y lo que el PC publica ─────────────────────────

fn out_dir() -> Option<PathBuf> {
    std::env::var_os("CROSS_FIXTURES_OUT").map(PathBuf::from)
}

/// `agenda.json` real del trabajador w1 + inventario real; se guardan si `CROSS_FIXTURES_OUT` está definido.
async fn publish_state(pool: &PgPool, stage: &str) -> (Value, Value) {
    let now = chrono::NaiveDate::from_ymd_opt(2026, 12, 23).unwrap().and_hms_opt(8, 0, 0).unwrap();
    let outputs = publish::outputs(pool, now).await.unwrap();
    let agenda: Value = serde_json::from_slice(&outputs.iter().find(|o| o.target == "agenda:w1").unwrap().bytes).unwrap();
    let inventory = serde_json::to_value(inventory_snapshot(pool).await.unwrap()).unwrap();
    if let Some(dir) = out_dir() {
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(format!("agenda-{stage}.json")), serde_json::to_string_pretty(&agenda).unwrap() + "\n").unwrap();
        std::fs::write(dir.join(format!("inventario-{stage}.json")), serde_json::to_string_pretty(&inventory).unwrap() + "\n").unwrap();
    }
    (agenda, inventory)
}

fn decision<'a>(agenda: &'a Value, edit_id: &str) -> &'a Value {
    agenda["saleEditDecisions"].as_array().unwrap().iter().find(|d| d["editId"] == edit_id).unwrap_or_else(|| panic!("sin decisión para {edit_id}"))
}

fn validation_of<'a>(agenda: &'a Value, report_id: &str) -> &'a Value {
    agenda["returnValidations"].as_array().unwrap().iter().find(|d| d["reportId"] == report_id).unwrap_or_else(|| panic!("sin validación para {report_id}"))
}

async fn edit_status(pool: &PgPool, edit_id: &str) -> (String, Option<String>) {
    sqlx::query_as("SELECT status, status_note FROM mobile_sale_edits WHERE device_id = $1 AND edit_id = $2")
        .bind(DEVICE)
        .bind(edit_id)
        .fetch_one(pool)
        .await
        .unwrap_or_else(|e| panic!("edición {edit_id}: {e}"))
}

async fn close_period(pool: &PgPool) {
    sqlx::query(
        "INSERT INTO payroll_settlements
             (worker_id, worker_name, period_kind, period_start, period_end, currency_decimals, base_salary,
              salary_period, proration_num, proration_den, base_amount, sales_count, sales_total,
              returns_total, commission_base, receives_commission, commission_basis, commission_bps,
              commission_amount, total_pay, formula)
         VALUES ('w1', 'Andrés Rojas', 'monthly', '2026-12-01', '2026-12-31', 2, 0, 'monthly', 1, 1, 0, 1,
                 1000000, 0, 1000000, FALSE, 'total', 0, 0, 0, 'prueba')",
    )
    .execute(pool)
    .await
    .unwrap();
}

#[sqlx::test(migrations = "./migrations")]
async fn phone_sale_edits_flow_and_what_the_pc_publishes_for_the_phone(pool: PgPool) {
    seed(&pool).await;
    pair(&pool).await;

    // Ids que genera el celular, en orden: 1 = fiado S2, 2 = fiado S3 (ventas), 3 = abono S2… se leen del archivo.
    let edits_of = |name: &str| -> Vec<Value> { payload_of(&load(name)[0])["saleEdits"].as_array().cloned().unwrap_or_default() };
    let s5_r1 = edits_of("04-edicion-aplicable")[0]["id"].as_str().unwrap().to_string();
    let s4_r1 = edits_of("05-edicion-rev1")[0]["id"].as_str().unwrap().to_string();
    let s4_r2 = edits_of("06-edicion-rev2")[0]["id"].as_str().unwrap().to_string();
    let by_local = |name: &str, local: i64| -> String {
        edits_of(name).iter().find(|e| e["localId"] == local).unwrap()["id"].as_str().unwrap().to_string()
    };
    let (s7_r1, s9_r1, s8_r1) = (by_local("07-ediciones-revision", 7), by_local("07-ediciones-revision", 8), by_local("07-ediciones-revision", 9));

    // ── Etapa 1: ventas, devoluciones y ediciones sin problema; llegan en el ORDEN CONTRARIO al del celular ──
    import(&pool, "01-ventas").await;
    import(&pool, "apk-anterior/03-devoluciones").await;
    assert_eq!((stock(&pool, GOM).await, stock(&pool, CHO).await), (131, 190));

    // S4 (5 uds): la revisión 2 (→ 3) llega ANTES que la 1 (→ 4): se aplica la 2 y la 1 queda `superseded`.
    let r2 = import(&pool, "06-edicion-rev2").await;
    assert_eq!((r2.sale_edits.received, r2.sale_edits.applied), (1, 1), "{:?}", r2.sale_edits);
    assert_eq!(stock(&pool, GOM).await, 133, "5 → 3: el stock sube 2");
    let r1 = import(&pool, "05-edicion-rev1").await;
    assert_eq!((r1.sale_edits.received, r1.sale_edits.superseded, r1.sale_edits.applied), (1, 1, 0), "{:?}", r1.sale_edits);
    assert_eq!(stock(&pool, GOM).await, 133, "la superada no mueve nada");
    assert_eq!(sale_qty(&pool, 4).await, 3);
    assert_eq!(sale_total(&pool, 4).await, 900_000);
    // S5 (10 → 4): Δ exacto +6; pagos = total nuevo.
    let applied = import(&pool, "04-edicion-aplicable").await;
    assert_eq!((applied.sale_edits.applied, applied.sale_edits.rejected), (1, 0), "{:?}", applied.sale_edits);
    assert_eq!((stock(&pool, GOM).await, sale_total(&pool, 5).await), (139, 1_200_000));
    assert_eq!(payments(&pool, 5).await, vec![("cash".into(), "default".into(), 1_200_000)]);
    // Reenviar una edición ya aplicada no la repite.
    let dup = import_workday_sales(&pool, load("04-edicion-aplicable").remove(0)).await.unwrap();
    assert!(dup.replayed);
    assert_eq!(stock(&pool, GOM).await, 139);

    let (agenda1, inventory1) = publish_state(&pool, "1-aplicadas").await;
    assert_eq!(decision(&agenda1, &s4_r2)["status"], "applied");
    assert_eq!(decision(&agenda1, &s4_r1)["status"], "superseded");
    assert_eq!(decision(&agenda1, &s5_r1)["status"], "applied");
    assert_eq!((decision(&agenda1, &s5_r1)["saleLocalId"].as_i64(), decision(&agenda1, &s5_r1)["revision"].as_i64()), (Some(5), Some(1)));
    // D-01: la nota con «<» del APK anterior se sanea y el informe entra (ya no se rechaza al importar).
    let sanitized: String = sqlx::query_scalar("SELECT note FROM seller_return_reports WHERE report_id = $1::uuid")
        .bind("00000000-0000-4000-9000-000000000005")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(sanitized, "Faltaban ‹ 5 cajas");
    // Rechazo al importar (H-10): la cantidad enorme (sin ninguna línea válida) llega al celular con origin = import.
    let rej_qty = validation_of(&agenda1, "00000000-0000-4000-9000-000000000006");
    assert_eq!(rej_qty["origin"], "import");
    assert!(rej_qty["note"].as_str().unwrap().contains("10000"), "{rej_qty}");
    assert_eq!(agenda1["capabilities"], json!({ "fiados": 1, "saleEdits": 1, "returnAttribution": 1, "regret": 1 }));
    assert_eq!(inventory1["applied_shift_ids"].as_array().unwrap().len(), 5, "01, 03, 04, 05 y 06");

    // ── Etapa 2: período liquidado → «en revisión»; huérfana; el administrador valida devoluciones ──
    close_period(&pool).await;
    let held = import(&pool, "07-ediciones-revision").await;
    assert_eq!(
        (held.sale_edits.received, held.sale_edits.en_revision, held.sale_edits.orphan, held.sale_edits.applied),
        (3, 2, 1, 0),
        "{:?}",
        held.sale_edits
    );
    assert_eq!(edit_status(&pool, &s7_r1).await.0, "en_revision");
    assert_eq!(edit_status(&pool, &s9_r1).await.0, "en_revision");
    assert_eq!(edit_status(&pool, &s8_r1).await.0, "orphan");
    assert_eq!((stock(&pool, GOM).await, sale_qty(&pool, 7).await), (139, 10), "en revisión no toca la venta");

    // Administrador: regret S6 aceptado + dinero; devolución de S2 ajustada; la sin venta rechazada.
    let pk = |n: u32| {
        let pool = pool.clone();
        async move {
            sqlx::query_scalar::<_, i64>("SELECT id FROM seller_return_reports WHERE report_id = $1::uuid")
                .bind(format!("00000000-0000-4000-9000-{n:012}"))
                .fetch_one(&pool)
                .await
                .unwrap()
        }
    };
    let accept = || ValidateDto { decision: "accepted".into(), performed_by: Some("andres".into()), ..Default::default() };
    validation::validate(&pool, pk(1).await, accept()).await.unwrap();
    money::return_money(&pool, pk(1).await, MoneyReturnDto { performed_by: Some("andres".into()), ..Default::default() }).await.unwrap();
    let s2 = reports::get(&pool, pk(4).await).await.unwrap();
    validation::validate(
        &pool,
        s2.id,
        ValidateDto {
            decision: "adjusted".into(),
            items: vec![ItemQty { item_id: s2.items.0[0].id.unwrap(), accepted_qty: 3 }],
            note: Some("Una estaba abierta".into()),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    validation::validate(&pool, pk(2).await, ValidateDto { decision: "rejected".into(), note: Some("No la recibimos".into()), ..Default::default() })
        .await
        .unwrap();
    assert_eq!(stock(&pool, GOM).await, 144, "139 + 2 (regret) + 3 (ajustada)");

    let (agenda2, inventory2) = publish_state(&pool, "2-en-revision").await;
    for (id, status) in [(&s7_r1, "en_revision"), (&s9_r1, "en_revision"), (&s8_r1, "orphan")] {
        let d = decision(&agenda2, id);
        assert_eq!(d["status"], status);
        assert!(d["note"].as_str().is_some_and(|n| !n.is_empty()), "pendiente con motivo: {d}");
    }
    assert_eq!(decision(&agenda2, &s5_r1)["status"], "applied");
    let regret = validation_of(&agenda2, "00000000-0000-4000-9000-000000000001");
    assert_eq!((regret["status"].as_str(), regret["link"].as_str(), regret["saleLocalId"].as_i64(), regret["moneyReturned"].as_bool()), (Some("accepted"), Some("linked"), Some(6), Some(true)));
    assert_eq!(regret["acceptedQty"], 2);
    let adjusted = validation_of(&agenda2, "00000000-0000-4000-9000-000000000004");
    assert_eq!((adjusted["status"].as_str(), adjusted["acceptedQty"].as_i64(), adjusted["saleLocalId"].as_i64()), (Some("adjusted"), Some(3), Some(2)));
    assert_eq!(adjusted["items"][0]["acceptedQty"], 3);
    assert!(adjusted.get("moneyReturned").is_none());
    let by_admin = validation_of(&agenda2, "00000000-0000-4000-9000-000000000002");
    assert_eq!((by_admin["status"].as_str(), by_admin.get("origin").is_none(), by_admin.get("link").is_none()), (Some("rejected"), true, true));
    assert_eq!(inventory2["applied_shift_ids"].as_array().unwrap().len(), 6);

    // ── Etapa 3: el administrador decide; llega la venta atrasada; abono y visitas ──
    let open = edits::list(&pool, edits::SaleEditFilter { status: Some("open".into()), ..Default::default() }).await.unwrap();
    let open_id = |edit: &str| open.iter().find(|e| e.edit_id == edit).unwrap().id;
    let applied = edits::decide(&pool, open_id(&s7_r1), edits::DecideDto { decision: "apply".into(), note: None, performed_by: Some("andres".into()) }).await.unwrap();
    assert_eq!((applied.status.as_str(), applied.period_closed), ("applied", true));
    let rejected = edits::decide(&pool, open_id(&s9_r1), edits::DecideDto { decision: "reject".into(), note: Some("No la acordamos".into()), performed_by: Some("andres".into()) }).await.unwrap();
    assert_eq!(rejected.status, "rejected");
    assert_eq!((stock(&pool, GOM).await, sale_qty(&pool, 7).await), (151, 3), "S7 10 → 3: el stock sube 7");
    assert_eq!(sale_qty(&pool, 8).await, 10, "la rechazada deja la venta como estaba");
    assert_eq!(credit_of(&pool, 8).await, None);

    // Llega la venta de la edición huérfana: se reintenta sola, pero el período sigue liquidado → en revisión.
    let late = import(&pool, "02-venta-huerfana").await;
    assert_eq!(late.rejected, vec![]);
    assert_eq!(edit_status(&pool, &s8_r1).await.0, "en_revision");
    assert_eq!((stock(&pool, CHO).await, sale_qty(&pool, 9).await), (184, 6));
    // Devolución atribuida a esa venta: ya vinculada → aceptar 2 chocolatinas.
    validation::validate(&pool, pk(3).await, accept()).await.unwrap();
    assert_eq!(stock(&pool, CHO).await, 186);

    import(&pool, "08-abono").await;
    import(&pool, "09-visita-a").await;
    import(&pool, "10-visita-b").await;
    // 200 − (10+20+3+4+4+3+10+1) + 2 + 3 = 150 gomitas; 200 − (10+6+2) + 2 = 184 chocolatinas.
    assert_eq!((stock(&pool, GOM).await, stock(&pool, CHO).await), (150, 184));

    let (agenda3, inventory3) = publish_state(&pool, "3-decididas").await;
    assert_eq!(decision(&agenda3, &s7_r1)["status"], "applied");
    assert_eq!(decision(&agenda3, &s9_r1)["status"], "rejected");
    assert_eq!(decision(&agenda3, &s9_r1)["note"], "Rechazada por el administrador: No la acordamos");
    assert_eq!(decision(&agenda3, &s8_r1)["status"], "en_revision");
    assert_eq!(validation_of(&agenda3, "00000000-0000-4000-9000-000000000003")["link"], "linked");
    // El inventario publicado dice lo mismo que la base.
    let find = |inv: &Value, code: &str| inv["products"].as_array().unwrap().iter().find(|p| p["barcode"] == code).unwrap()["stock"].as_i64().unwrap();
    assert_eq!((find(&inventory3, GOM), find(&inventory3, CHO)), (150, 184));
    assert_eq!(inventory3["applied_shift_ids"].as_array().unwrap().len(), 10, "01, 02, 03, 04, 05, 06, 07, 08, 09 y 10");
}

fn rejects(what: &str, result: Result<WorkdaySalesImportReport, WorkdayImportError>, contains: &str) {
    let message = match result {
        Ok(_) => panic!("{what} no debía importarse"),
        Err(error) => error.to_string(),
    };
    assert!(message.contains(contains), "{what}: {message}");
}

/// Cambia el contenido de una jornada y la vuelve a firmar con la clave de prueba (el celular de esa época).
fn mutated(name: &str, change: impl FnOnce(&mut Value)) -> Value {
    let mut payload = payload_of(&load(name).remove(0));
    change(&mut payload);
    sign_payload(&serde_json::to_string(&payload).unwrap())
}

// ───────────────────────── Divergencias de texto y fechas (M5) ─────────────────────────

#[sqlx::test(migrations = "./migrations")]
async fn current_phone_texts_with_angle_brackets_import_without_rejections(pool: PgPool) {
    seed(&pool).await;
    pair(&pool).await;
    import(&pool, "01-ventas").await;
    // El celular de M5 sustituye «<» y «>» por «‹» y «›» al exportar: nada se rechaza.
    let reports = import(&pool, "03-devoluciones").await;
    assert_eq!((reports.return_reports.received, reports.return_reports.stored), (5, 5), "{:?}", reports.return_reports);
    assert_eq!(reports.return_reports.rejected, vec![]);
    let note: String = sqlx::query_scalar("SELECT note FROM seller_return_reports WHERE report_id = $1::uuid")
        .bind("00000000-0000-4000-9000-000000000005")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(note, "Faltaban ‹ 5 cajas");

    // Venta mixta con «<» en la nota del fiado y en las observaciones.
    let mixed = import(&pool, "11-notas-con-menor-que").await;
    assert_eq!((mixed.rejected.len(), mixed.imported.len()), (0, 1), "{mixed:?}");
    assert_eq!((mixed.credit.credits.stored, mixed.credit.rejected.len()), (1, 0), "{:?}", mixed.credit);
    assert_eq!(credit_of(&pool, 12).await.map(|c| c.0), Some(300_000));
    let note: Option<String> = sqlx::query_scalar("SELECT note FROM fiados WHERE total = 300000").fetch_one(&pool).await.unwrap();
    assert_eq!(note.as_deref(), Some("Paga ‹ viernes"));
}

#[sqlx::test(migrations = "./migrations")]
async fn old_phone_credit_note_with_angle_bracket_is_sanitized_and_the_sale_imports(pool: PgPool) {
    // D-01 (APK anterior): la nota del fiado con «<» antes hacía rechazar el FIADO y, por arrastre, la VENTA ENTERA
    // («Los pagos no suman el total»). Ahora el texto se sanea y todo entra.
    seed(&pool).await;
    pair(&pool).await;
    let report = import_workday_sales(&pool, load("apk-anterior/11-notas-con-menor-que").remove(0)).await.unwrap();
    assert!(report.signed);
    assert_eq!((report.imported.len(), report.rejected.len()), (1, 0), "{report:?}");
    assert_eq!((report.credit.credits.stored, report.credit.rejected.len()), (1, 0), "{:?}", report.credit);
    assert_eq!(credit_of(&pool, 12).await.map(|c| c.0), Some(300_000));
    let note: Option<String> = sqlx::query_scalar("SELECT note FROM fiados WHERE total = 300000").fetch_one(&pool).await.unwrap();
    assert_eq!(note.as_deref(), Some("Paga ‹ viernes"));
    let observations: Option<String> = sqlx::query_scalar("SELECT notes FROM sales").fetch_one(&pool).await.unwrap();
    assert!(observations.is_some_and(|text| !text.contains('<')), "las observaciones de la venta tampoco rechazan");
}

#[sqlx::test(migrations = "./migrations")]
async fn free_texts_with_control_characters_never_reject_a_sale_or_an_edit(pool: PgPool) {
    seed(&pool).await;
    pair(&pool).await;
    import(&pool, "01-ventas").await;
    // Venta toda fiada con nota/nombre/observaciones llenos de «<», «>» y caracteres de control.
    let file = mutated("11-notas-con-menor-que", |payload| {
        payload["creditSales"][0]["note"] = json!("<script>\u{7}x</script>\u{0}");
        payload["creditSales"][0]["storeName"] = json!("<Mini>\u{1} Mercado");
        payload["sales"][0]["observations"] = json!("a<b>\u{0}c");
    });
    let report = import_workday_sales(&pool, file).await.unwrap();
    assert_eq!((report.imported.len(), report.rejected.len(), report.credit.rejected.len()), (1, 0, 0), "{report:?}");
    let (note, store): (Option<String>, String) = sqlx::query_as("SELECT note, store_name FROM fiados WHERE total = 300000").fetch_one(&pool).await.unwrap();
    assert_eq!(note.as_deref(), Some("‹script›x‹/script›"));
    assert_eq!(store, "‹Mini› Mercado");

    // Edición (S5 10 → 4) con nota «<»: se aplica; la nota queda saneada.
    let edit = mutated("04-edicion-aplicable", |payload| {
        payload["saleEdits"][0]["note"] = json!("Eran <4>, no 10\u{0}");
    });
    let applied = import_workday_sales(&pool, edit).await.unwrap();
    assert_eq!((applied.sale_edits.applied, applied.sale_edits.rejected), (1, 0), "{:?}", applied.sale_edits);
}

#[sqlx::test(migrations = "./migrations")]
async fn a_credit_due_before_its_sale_keeps_the_sale_and_the_credit_and_leaves_a_notice(pool: PgPool) {
    // D-03: un `dueDate` anterior a la fecha de la venta ya no rechaza el fiado ni la venta: el fiado se guarda sin
    // vencimiento y el registro de recepción de la jornada deja constancia («vencimiento inválido ignorado»).
    seed(&pool).await;
    pair(&pool).await;
    let file = mutated("01-ventas", |payload| {
        payload["creditSales"][0]["dueDate"] = json!("2026-12-01");
    });
    let report = import_workday_sales(&pool, file).await.unwrap();
    assert_eq!((report.imported.len(), report.rejected.len()), (8, 0), "{report:?}");
    assert_eq!(report.credit.rejected.len(), 0, "{:?}", report.credit);
    assert_eq!(count(&pool, "fiados").await, 2);
    assert_eq!(report.credit.warnings.len(), 1, "{:?}", report.credit);
    assert!(report.credit.warnings[0].2.contains("vencimiento inválido ignorado"), "{:?}", report.credit.warnings);
    let dues: Vec<Option<String>> = sqlx::query_scalar("SELECT due_date::text FROM fiados ORDER BY total DESC").fetch_all(&pool).await.unwrap();
    assert_eq!(dues.iter().filter(|due| due.is_none()).count(), 1, "el fiado afectado queda sin vencimiento: {dues:?}");
    // El aviso queda guardado en el registro de la jornada (lo que ve el administrador al recibirla).
    let stored: serde_json::Value = sqlx::query_scalar("SELECT result FROM workday_sales_imports").fetch_one(&pool).await.unwrap();
    assert!(stored["credit"]["warnings"][0][2].as_str().unwrap().contains("vencimiento inválido ignorado"));
}

#[sqlx::test(migrations = "./migrations")]
async fn an_excessive_quantity_rejects_only_that_report_line(pool: PgPool) {
    // D-02: con otra línea válida en el mismo informe, solo se descarta la excedida (con motivo).
    seed(&pool).await;
    pair(&pool).await;
    import(&pool, "01-ventas").await;
    let file = mutated("apk-anterior/03-devoluciones", |payload| {
        payload["returnReports"][5]["items"].as_array_mut().unwrap().push(json!({
            "productId": CHO, "name": "Chocolatina", "quantity": 2
        }));
    });
    let report = import_workday_sales(&pool, file).await.unwrap();
    assert_eq!((report.return_reports.received, report.return_reports.stored), (6, 6), "{:?}", report.return_reports);
    assert_eq!(report.return_reports.rejected.len(), 1, "{:?}", report.return_reports.rejected);
    assert!(report.return_reports.rejected[0].reason.contains("15000"));
    let items: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM seller_return_report_items i JOIN seller_return_reports r ON r.id = i.report_pk WHERE r.report_id = $1::uuid",
    )
    .bind("00000000-0000-4000-9000-000000000006")
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(items, 1, "solo la línea buena quedó");
}

/// El archivo 12 del celular declara la tienda `TDA:12` para la venta 7, que fue de `TDA:13` (dato de la
/// fixture). Con los clientes ya creados en el PC esa diferencia sí se nota: se corrige la tienda para probar solo D-06.
async fn import_edited_sale_report(pool: &PgPool) -> WorkdaySalesImportReport {
    let file = mutated("12-devolucion-venta-editada", |payload| {
        payload["returnReports"][0]["storeId"] = json!("TDA:13");
    });
    import_workday_sales(pool, file).await.unwrap()
}

async fn report_link(pool: &PgPool) -> (String, Option<i32>) {
    sqlx::query_as("SELECT sale_link, sale_id FROM seller_return_reports WHERE report_id = $1::uuid")
        .bind("00000000-0000-4000-9000-000000000006")
        .fetch_one(pool)
        .await
        .unwrap()
}

#[sqlx::test(migrations = "./migrations")]
async fn a_report_about_an_edited_sale_links_once_its_pending_edit_arrives(pool: PgPool) {
    // D-06: el celular declara el total de la venta COMO QUEDÓ tras su edición (9.000); el PC conoce la original
    // (30.000). Mientras no conozca la edición queda `mismatch`; cuando llega (aunque quede «en revisión») se vincula.
    seed(&pool).await;
    pair(&pool).await;
    import(&pool, "01-ventas").await;
    let out = import_edited_sale_report(&pool).await;
    assert_eq!((out.return_reports.received, out.return_reports.stored), (1, 1), "{:?}", out.return_reports);
    assert_eq!(report_link(&pool).await, ("mismatch".to_string(), Some(sale_pk(&pool, 7).await)));

    close_period(&pool).await;
    import(&pool, "07-ediciones-revision").await; // S7 → en revisión (período liquidado)
    assert_eq!(report_link(&pool).await, ("linked".to_string(), Some(sale_pk(&pool, 7).await)));
}

#[sqlx::test(migrations = "./migrations")]
async fn a_report_arriving_after_the_pending_edit_links_directly_but_not_after_it_is_rejected(pool: PgPool) {
    seed(&pool).await;
    pair(&pool).await;
    import(&pool, "01-ventas").await;
    close_period(&pool).await;
    import(&pool, "07-ediciones-revision").await;
    let edits_of = payload_of(&load("07-ediciones-revision")[0])["saleEdits"].as_array().unwrap().clone();
    let s7 = edits_of.iter().find(|e| e["localId"] == 7).unwrap()["id"].as_str().unwrap().to_string();

    // El administrador rechaza la edición de S7: su total ya no cuenta; el informe (que declara 9.000) no cuadra.
    let open = edits::list(&pool, edits::SaleEditFilter { status: Some("open".into()), ..Default::default() }).await.unwrap();
    let id = open.iter().find(|e| e.edit_id == s7).unwrap().id;
    edits::decide(&pool, id, edits::DecideDto { decision: "reject".into(), note: Some("No".into()), performed_by: Some("andres".into()) }).await.unwrap();
    import_edited_sale_report(&pool).await;
    assert_eq!(report_link(&pool).await.0, "mismatch");
}

#[sqlx::test(migrations = "./migrations")]
async fn a_report_arriving_after_a_pending_edit_is_linked_on_arrival(pool: PgPool) {
    seed(&pool).await;
    pair(&pool).await;
    import(&pool, "01-ventas").await;
    close_period(&pool).await;
    import(&pool, "07-ediciones-revision").await;
    import_edited_sale_report(&pool).await;
    assert_eq!(report_link(&pool).await, ("linked".to_string(), Some(sale_pk(&pool, 7).await)));
}

// ───────────────────────── Jornada vieja + archivos dañados ─────────────────────────

#[sqlx::test(migrations = "./migrations")]
async fn an_old_signed_workday_and_the_new_ones_coexist(pool: PgPool) {
    seed(&pool).await;
    // La jornada vieja (celular anterior a los campos nuevos) usa los códigos 7700000000012 y …067.
    for (barcode, price) in [("7700000000012", 5_500_i64), ("7700000000067", 2_600)] {
        let category: i32 = sqlx::query_scalar("INSERT INTO categories (name) VALUES ($1) RETURNING id").bind(format!("c{barcode}")).fetch_one(&pool).await.unwrap();
        let product: i32 = sqlx::query_scalar("INSERT INTO products (category_id, name) VALUES ($1, $2) RETURNING id").bind(category).bind(format!("P {barcode}")).fetch_one(&pool).await.unwrap();
        sqlx::query("INSERT INTO product_variants (product_id, attributes, barcode, price, stock) VALUES ($1, '{}'::jsonb, $2, $3, 100)")
            .bind(product)
            .bind(barcode)
            .bind(price)
            .execute(&pool)
            .await
            .unwrap();
    }
    pair(&pool).await;
    let old: Value = serde_json::from_str(&std::fs::read_to_string(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/data/jornada-firmada-celular.json")).unwrap()).unwrap();
    for day in old["workdays"].as_array().unwrap() {
        let payload = payload_of(day);
        assert!(payload.get("creditSales").is_none() && payload["sales"][0].get("local_id").is_none(), "es una jornada vieja de verdad");
        let report = import_workday_sales(&pool, day.clone()).await.unwrap();
        assert_eq!(report.rejected, vec![]);
    }
    // El `local_id` de la vieja se deduce del sufijo numérico del id; el método sigue siendo `explicit`.
    let method_sources: Vec<String> = sqlx::query_scalar("SELECT DISTINCT method_source FROM sale_payments").fetch_all(&pool).await.unwrap();
    assert_eq!(method_sources, vec!["explicit".to_string()]);
    let derived: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM imported_workday_sales WHERE source_local_id IS NOT NULL").fetch_one(&pool).await.unwrap();
    assert_eq!(derived, 3);
    // Las nuevas conviven con la vieja del mismo celular y trabajador.
    let new = import(&pool, "01-ventas").await;
    assert_eq!((new.rejected.len(), new.imported.len()), (0, 8));
    assert_eq!(count(&pool, "sales").await, 11);
}

#[sqlx::test(migrations = "./migrations")]
async fn corrupt_tampered_unpaired_and_revoked_files_never_touch_the_database(pool: PgPool) {
    seed(&pool).await;
    pair(&pool).await;
    let good = load("01-ventas").remove(0);
    let untouched = |pool: PgPool| async move {
        (count(&pool, "sales").await, count(&pool, "imported_workday_sales").await, count(&pool, "fiados").await,
         stock(&pool, GOM).await, stock(&pool, CHO).await)
    };
    let expected = (0, 0, 0, 200, 200);

    // 1) Un byte cambiado en el contenido firmado.
    let mut tampered = good.clone();
    let text = tampered["payload"].as_str().unwrap().replacen("\"amount\":3000000", "\"amount\":3000001", 1);
    tampered["payload"] = json!(text);
    rejects("firma inválida", import_workday_sales(&pool, tampered).await, "firma");
    // 2) Firma con largo o texto imposible.
    let mut short = good.clone();
    short["signature"] = json!("abcd");
    rejects("firma corta", import_workday_sales(&pool, short).await, "firma");
    let mut not_hex = good.clone();
    not_hex["public_key"] = json!("zz".repeat(32));
    rejects("clave no hexadecimal", import_workday_sales(&pool, not_hex).await, "clave");
    // 3) Firma válida sobre un contenido que NO es JSON (archivo cortado).
    let cut = &good["payload"].as_str().unwrap()[..400];
    rejects("contenido cortado", import_workday_sales(&pool, sign_payload(cut)).await, "JSON");
    // 4) Sobre sin payload / formato desconocido.
    let mut no_payload = good.clone();
    no_payload.as_object_mut().unwrap().remove("payload");
    rejects("sin payload", import_workday_sales(&pool, no_payload).await, "payload");
    let mut future = good.clone();
    future["format_version"] = json!(2);
    rejects("versión futura", import_workday_sales(&pool, future).await, "Versión");
    // 5) Firmado por OTRA clave (no vinculada) con la política «exigir firma».
    let other = SigningKey::from_bytes(&[9; 32]);
    let text = good["payload"].as_str().unwrap();
    let stranger = json!({
        "format": "cashflow-signed-workday", "format_version": 1, "algorithm": "ed25519",
        "public_key": hex::encode(other.verifying_key().to_bytes()),
        "signature": hex::encode(other.sign(text.as_bytes()).to_bytes()), "payload": text,
    });
    rejects("clave de otro celular", import_workday_sales(&pool, stranger).await, "");
    // 6) Sin firma alguna con la política activa.
    rejects("sin firma", import_workday_sales(&pool, payload_of(&good)).await, "");
    assert_eq!(untouched(pool.clone()).await, expected, "nada de lo anterior tocó la base");

    // 7) Celular revocado: ni el archivo bueno entra.
    workday_devices::revoke_device(&pool, DEVICE).await.unwrap();
    rejects("celular revocado", import_workday_sales(&pool, good.clone()).await, "");
    assert_eq!(untouched(pool.clone()).await, expected);
}
