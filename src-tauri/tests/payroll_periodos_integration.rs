//! Nómina: ciclo de corte configurable (NOM-6), aviso de pago (NOM-7), comisión sobre lo vendido
//! mostrando el fiado (NOM-8) y reserva para anticipos (NOM-9). Dinero en centésimas de COP.
//!
//! Caso real (constantes verificadas a mano): sueldo $ 1.300.000 quincenal, comisión 1,5 %,
//! ventas $ 8.450.000 (de ellas $ 1.200.000 fiado), devoluciones $ 230.000, reserva 10 %:
//!   base de comisión  = 8.450.000 − 230.000        = 8.220.000
//!   comisión          = 1,5 % × 8.220.000          =   123.300
//!   de ella, fiado    = 1,5 % × 1.200.000          =    18.000
//!   total a pagar     = 1.300.000 + 123.300        = 1.423.300
//!   reserva 10 %      =                              142.330
//!   a pagar ahora     = 1.423.300 − 142.330        = 1.280.970

use chrono::NaiveDate;
use pos_lib::modules::payroll::calc::PeriodKind;
use pos_lib::modules::payroll::service::{
    self, PayrollLine, SavePayrollCycleDto, SavePayrollProfileDto, SavePayrollSettingsDto,
};
use pos_lib::modules::returns::{
    dto::{CreateReturnDto, ReturnItemDto},
    models::{ReturnDestination, ReturnReason},
    service as returns_service,
};
use pos_lib::modules::sales::workday_import::import_workday_sales;
use serde_json::{json, Value};
use sqlx::PgPool;
use uuid::Uuid;

const BARCODE: &str = "7700000000043";
const SALARY: i64 = 130_000_000;
const RETURN_UNIT: i64 = 11_500_000; // $ 115.000 × 2 = $ 230.000
const RETURNS: i64 = 23_000_000;
const BIG_SALE: i64 = 822_000_000; // $ 8.220.000
const SALES: i64 = 845_000_000;
const CREDIT: i64 = 120_000_000;
const BASE: i64 = 822_000_000;
const COMMISSION: i64 = 12_330_000;
const ON_CREDIT: i64 = 1_800_000;
const TOTAL: i64 = 142_330_000;
const RESERVE: i64 = 14_233_000;
const NOW: i64 = 128_097_000;

fn day(text: &str) -> NaiveDate {
    text.parse().unwrap()
}

async fn seed(pool: &PgPool) {
    let category: i32 = sqlx::query_scalar("INSERT INTO categories (name) VALUES ('dulces') RETURNING id")
        .fetch_one(pool)
        .await
        .unwrap();
    let product: i32 =
        sqlx::query_scalar("INSERT INTO products (category_id, name) VALUES ($1, 'Gomitas 80 g') RETURNING id")
            .bind(category)
            .fetch_one(pool)
            .await
            .unwrap();
    sqlx::query(
        "INSERT INTO product_variants (product_id, attributes, barcode, price, stock, allow_negative)
         VALUES ($1, '{}'::jsonb, $2, 1000, 100000, TRUE)",
    )
    .bind(product)
    .bind(BARCODE)
    .execute(pool)
    .await
    .unwrap();
}

fn sale_json(source_id: &str, local_id: i64, created_at: &str, qty: i64, unit: i64, cash: i64) -> Value {
    let total = unit * qty;
    json!({
        "id": source_id, "local_id": local_id, "invoice": format!("F-{local_id}"), "visit_id": null,
        "customer_key": null, "created_at": created_at, "observations": null, "status": "completed",
        "subtotal": total, "discount": 0, "tax": 0, "total": total,
        "items": [{ "barcode": BARCODE, "name": "Gomitas 80 g", "quantity": qty,
                    "unit_price": unit, "discount": 0, "tax": 0, "subtotal": total }],
        "payments": [{ "method": "cash", "amount": cash }]
    })
}

fn workday(worker: &str, export_id: &str, sales: Vec<Value>, extra: Value) -> Value {
    let mut file = json!({
        "schema_version": 1, "export_id": export_id, "exported_at": "2026-12-23T18:00:00-05:00",
        "source": { "application": "CashFlow-POS", "device_id": format!("movil-{worker}") },
        "worker": { "id": worker, "name": format!("Vendedor {worker}") }, "route": null,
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

async fn worker(pool: &PgPool, id: &str, salary: i64, commission: bool, reserve_bps: i32) {
    sqlx::query("INSERT INTO field_workers (id, name) VALUES ($1, $1) ON CONFLICT DO NOTHING")
        .bind(id)
        .execute(pool)
        .await
        .unwrap();
    service::save_profile(
        pool,
        SavePayrollProfileDto {
            worker_id: id.into(),
            base_salary: salary,
            salary_period: "biweekly".into(),
            receives_commission: commission,
            commission_bps: None,
        },
    )
    .await
    .unwrap();
    service::save_advance_reserve(pool, id, reserve_bps).await.unwrap();
}

/// Reglas: período nominal quincenal, comisión 1,5 %.
async fn biweekly_rules(pool: &PgPool) {
    service::save_settings(
        pool,
        SavePayrollSettingsDto {
            period_kind: "biweekly".into(),
            default_commission_bps: 150,
            proration_method: "commercial".into(),
            days_weekly: 7,
            days_biweekly: 15,
            days_monthly: 30,
        },
    )
    .await
    .unwrap();
}

/// Importa las ventas del caso real de `w` el día `date`: una de $ 230.000 (se devolverá) y otra
/// de $ 8.220.000 con $ 1.200.000 a fiado. Devuelve las devoluciones ya registradas ese día.
async fn real_sales(pool: &PgPool, w: &str, date: &str) {
    let at = format!("{date}T10:00:00-05:00");
    let small = sale_json(&format!("small-{w}"), 1, &at, 2, RETURN_UNIT, 2 * RETURN_UNIT);
    let big = sale_json(&format!("big-{w}"), 2, &at, 1, BIG_SALE, BIG_SALE - CREDIT);
    let extra = json!({ "creditSales": [{ "id": format!("c-{w}"), "saleId": format!("big-{w}"),
                        "storeName": "La Esquina", "date": date, "amount": CREDIT }] });
    let report = import_workday_sales(pool, workday(w, &format!("exp-{w}-{date}"), vec![small, big], extra))
        .await
        .unwrap();
    assert_eq!(report.credit.credits.stored, 1, "{:?}", report.credit);
    // Devolución de las dos unidades de la venta chica, registrada ese día (mediodía de Bogotá).
    let (sale_id, item_id): (i32, i32) = sqlx::query_as(
        "SELECT i.sale_id, (SELECT MIN(id) FROM sale_items WHERE sale_id = i.sale_id)
         FROM imported_workday_sales i WHERE i.device_id = $1 AND i.source_local_id = 1",
    )
    .bind(format!("movil-{w}"))
    .fetch_one(pool)
    .await
    .unwrap();
    let id = returns_service::create_return(
        pool,
        CreateReturnDto {
            idempotency_key: Uuid::new_v4(),
            sale_id,
            route_id: None,
            deliverer_id: None,
            deliverer_name: None,
            return_date: day(date),
            reason_code: ReturnReason::Damaged,
            reason_note: None,
            items: vec![ReturnItemDto {
                sale_item_id: item_id,
                quantity: 2,
                quantity_milli: None,
                destination: ReturnDestination::Restock,
            }],
            created_by: Some("nomina-test".into()),
        },
    )
    .await
    .unwrap()
    .header
    .id;
    sqlx::query("UPDATE sale_returns SET created_at = ($2 || ' 12:00')::TIMESTAMP AT TIME ZONE 'America/Bogota' WHERE id = $1")
        .bind(id)
        .bind(date)
        .execute(pool)
        .await
        .unwrap();
}

fn find<'a>(p: &'a service::PayrollPreview, w: &str) -> &'a PayrollLine {
    p.lines.iter().find(|l| l.worker_id == w).unwrap_or_else(|| panic!("{w} no aparece"))
}

async fn cycle(pool: &PgPool, mode: &str, days: Option<i32>, anchor: Option<&str>, pay_day: Option<i32>) {
    service::save_cycle(pool, SavePayrollCycleDto { mode: mode.into(), days, anchor: anchor.map(day), pay_day })
        .await
        .unwrap();
}

async fn count_settlements(pool: &PgPool) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM payroll_settlements").fetch_one(pool).await.unwrap()
}

// ------------------------------------------------------------------------------------------

#[sqlx::test(migrations = "./migrations")]
async fn calendar_mode_is_the_default_and_the_real_case_is_exact(pool: PgPool) {
    seed(&pool).await;
    biweekly_rules(&pool).await;
    worker(&pool, "w1", SALARY, true, 1_000).await;
    real_sales(&pool, "w1", "2026-10-05").await;

    let settings = service::get_settings(&pool).await.unwrap();
    assert_eq!(settings.cycle_mode, "calendar");
    assert_eq!(service::payroll_due_notice(&pool, day("2026-10-14")).await.unwrap(), None);

    let p = service::preview(&pool, PeriodKind::Biweekly, day("2026-10-10")).await.unwrap();
    assert_eq!((p.period_start, p.period_end), (day("2026-10-01"), day("2026-10-15")));
    assert_eq!((p.cycle_mode.as_str(), p.overlap_warnings.len()), ("calendar", 0));
    let l = find(&p, "w1");
    assert_eq!((l.sales_total, l.returns_total), (SALES, RETURNS));
    assert_eq!(l.credit_pending, CREDIT);
    assert_eq!(l.commission_base, BASE);
    assert_eq!(l.base_amount, SALARY);
    assert_eq!(l.commission_amount, COMMISSION);
    assert_eq!(l.commission_on_credit, ON_CREDIT);
    assert_eq!(l.total_pay, TOTAL);
    assert_eq!((l.advance_reserve_bps, l.advance_reserve, l.net_to_pay_now), (1_000, RESERVE, NOW));
    assert!(l.formula.contains("fiado pendiente"), "{}", l.formula);
    assert!(l.formula.contains("reserva para anticipos 10 %"), "{}", l.formula);

    // Cierre: la foto guarda todo, y no cambia aunque cambie la configuración o el fiado se pague.
    let closed = service::close_period(&pool, PeriodKind::Biweekly, day("2026-10-10"), vec!["w1".into()], vec![])
        .await
        .unwrap();
    let s = &closed.created[0];
    assert_eq!(
        (s.commission_amount, s.commission_on_credit, s.total_pay, s.advance_reserve, s.advance_reserve_bps),
        (COMMISSION, ON_CREDIT, TOTAL, RESERVE, 1_000)
    );
    assert_eq!((s.cycle_mode.as_str(), s.period_kind.as_str()), ("calendar", "biweekly"));
    assert!(s.formula.contains("fiado pendiente") && s.formula.contains("a pagar ahora"));

    service::save_advance_reserve(&pool, "w1", 0).await.unwrap();
    let mut next = workday("w1", "exp-abono", vec![], json!({}));
    next["creditPayments"] = json!([{ "id": "p-1", "creditId": "c-w1", "amount": CREDIT, "method": "cash",
                                      "paidAt": "2026-10-20T10:00:00-05:00" }]);
    import_workday_sales(&pool, next).await.unwrap();
    let p = service::preview(&pool, PeriodKind::Biweekly, day("2026-10-10")).await.unwrap();
    let l = find(&p, "w1");
    assert_eq!(l.credit_pending, 0, "el fiado ya se pagó (cifra de hoy)");
    assert_eq!((l.commission_on_credit, l.advance_reserve, l.net_to_pay_now), (ON_CREDIT, RESERVE, NOW));
    assert_eq!(l.formula, s.formula);

    // La fila cerrada es inmutable también en los campos nuevos.
    for sql in [
        "UPDATE payroll_settlements SET advance_reserve = 0",
        "UPDATE payroll_settlements SET commission_on_credit = 0",
        "UPDATE payroll_settlements SET cycle_mode = 'pay_day'",
        "UPDATE payroll_settlements SET advance_reserve_bps = 0",
    ] {
        assert!(sqlx::query(sql).execute(&pool).await.is_err(), "{sql}");
    }
    // Marcar el pago (única modificación permitida) sigue funcionando.
    assert!(sqlx::query("UPDATE payroll_settlements SET paid_on = '2026-10-16'").execute(&pool).await.is_ok());
}

#[sqlx::test(migrations = "./migrations")]
async fn zero_reserve_and_no_credit_change_nothing(pool: PgPool) {
    seed(&pool).await;
    biweekly_rules(&pool).await;
    worker(&pool, "w1", SALARY, true, 0).await;
    let at = "2026-10-05T10:00:00-05:00";
    import_workday_sales(
        &pool,
        workday("w1", "exp-1", vec![sale_json("s1", 1, at, 1, BIG_SALE, BIG_SALE)], json!({})),
    )
    .await
    .unwrap();
    let p = service::preview(&pool, PeriodKind::Biweekly, day("2026-10-10")).await.unwrap();
    let l = find(&p, "w1");
    // 1,5 % de 8.220.000 = 123.300; total = 1.423.300; nada reservado, nada de fiado.
    assert_eq!((l.commission_amount, l.total_pay), (COMMISSION, TOTAL));
    assert_eq!((l.advance_reserve, l.net_to_pay_now, l.commission_on_credit), (0, TOTAL, 0));
    assert!(!l.formula.contains("fiado") && !l.formula.contains("reserva"), "{}", l.formula);
}

#[sqlx::test(migrations = "./migrations")]
async fn reserve_validation_and_full_reserve(pool: PgPool) {
    seed(&pool).await;
    biweekly_rules(&pool).await;
    worker(&pool, "w1", SALARY, false, 10_000).await;
    for bad in [-1, 10_001] {
        let e = service::save_advance_reserve(&pool, "w1", bad).await.unwrap_err().to_string();
        assert!(e.contains("entre 0 y 100"), "{e}");
    }
    assert!(service::save_advance_reserve(&pool, "nadie", 100).await.is_err());
    // El perfil guardado después conserva la reserva.
    service::save_profile(
        &pool,
        SavePayrollProfileDto {
            worker_id: "w1".into(),
            base_salary: SALARY,
            salary_period: "biweekly".into(),
            receives_commission: false,
            commission_bps: None,
        },
    )
    .await
    .unwrap();
    let p = service::preview(&pool, PeriodKind::Biweekly, day("2026-10-10")).await.unwrap();
    let l = find(&p, "w1");
    assert_eq!((l.total_pay, l.advance_reserve, l.net_to_pay_now), (SALARY, SALARY, 0));
    let closed = service::close_period(&pool, PeriodKind::Biweekly, day("2026-10-10"), vec!["w1".into()], vec![])
        .await
        .unwrap();
    assert_eq!(closed.created[0].advance_reserve, SALARY);
}

#[sqlx::test(migrations = "./migrations")]
async fn every_n_days_cycle_is_used_by_preview_and_close_and_closed_cycles_are_not_overlapped(pool: PgPool) {
    seed(&pool).await;
    biweekly_rules(&pool).await;
    worker(&pool, "w1", SALARY, true, 1_000).await;
    real_sales(&pool, "w1", "2026-10-07").await;

    // Ciclos de 15 días desde el 20-sep: 20-sep→4-oct, 5-oct→19-oct.
    cycle(&pool, "every_n_days", Some(15), Some("2026-09-20"), None).await;
    let p = service::preview(&pool, PeriodKind::Monthly, day("2026-10-10")).await.unwrap();
    assert_eq!((p.period_start, p.period_end), (day("2026-10-05"), day("2026-10-19")));
    assert_eq!(p.cycle_mode, "every_n_days");
    assert_eq!(p.period_kind, "biweekly", "manda el tipo nominal de las reglas, no el que pide la pantalla");
    let l = find(&p, "w1");
    assert_eq!((l.total_pay, l.advance_reserve, l.net_to_pay_now), (TOTAL, RESERVE, NOW));
    assert_eq!(l.proration_num, l.proration_den, "sueldo quincenal en ciclo nominal quincenal: completo");

    let closed = service::close_period(&pool, PeriodKind::Monthly, day("2026-10-10"), vec!["w1".into()], vec![])
        .await
        .unwrap();
    let s = &closed.created[0];
    assert_eq!((s.period_start, s.period_end), (day("2026-10-05"), day("2026-10-19")));
    assert_eq!((s.cycle_mode.as_str(), s.period_kind.as_str()), ("every_n_days", "biweekly"));
    assert_eq!(s.total_pay, TOTAL);
    // Repetir no duplica.
    let again = service::close_period(&pool, PeriodKind::Monthly, day("2026-10-12"), vec!["w1".into()], vec![])
        .await
        .unwrap();
    assert_eq!((again.created.len(), again.already_closed.len()), (0, 1));

    // Cambiar el ciclo a «día de pago 15»: 16-sep→15-oct cruza la liquidación cerrada del 5 al 19-oct.
    cycle(&pool, "pay_day", None, None, Some(15)).await;
    let p = service::preview(&pool, PeriodKind::Biweekly, day("2026-10-10")).await.unwrap();
    assert_eq!((p.period_start, p.period_end), (day("2026-09-16"), day("2026-10-15")));
    assert_eq!(p.overlap_warnings.len(), 1, "{:?}", p.overlap_warnings);
    assert!(p.overlap_warnings[0].contains("2026-10-05") && p.overlap_warnings[0].contains("no se reabre"));
    let before = count_settlements(&pool).await;
    let e = service::close_period(&pool, PeriodKind::Biweekly, day("2026-10-10"), vec!["w1".into()], vec![])
        .await
        .unwrap_err()
        .to_string();
    assert!(e.contains("se cruza") && e.contains("no se reabre ni se solapa"), "{e}");
    assert_eq!(count_settlements(&pool).await, before);
    // La liquidación cerrada sigue intacta.
    let rows = service::list_settlements(&pool, 10).await.unwrap();
    assert_eq!((rows[0].total_pay, rows[0].advance_reserve), (TOTAL, RESERVE));
}

#[sqlx::test(migrations = "./migrations")]
async fn pay_day_cycle_ends_on_the_pay_day_inclusive(pool: PgPool) {
    seed(&pool).await;
    biweekly_rules(&pool).await;
    worker(&pool, "w1", SALARY, true, 1_000).await;
    // 20-oct pertenece al ciclo 16-oct → 15-nov (D = 15); el 16-nov ya es del siguiente.
    real_sales(&pool, "w1", "2026-10-20").await;
    cycle(&pool, "pay_day", None, None, Some(15)).await;
    let p = service::preview(&pool, PeriodKind::Monthly, day("2026-11-15")).await.unwrap();
    assert_eq!((p.period_start, p.period_end), (day("2026-10-16"), day("2026-11-15")));
    assert_eq!(find(&p, "w1").sales_total, SALES);
    let next = service::preview(&pool, PeriodKind::Monthly, day("2026-11-16")).await.unwrap();
    assert_eq!((next.period_start, next.period_end), (day("2026-11-16"), day("2026-12-15")));
    assert_eq!(find(&next, "w1").sales_total, 0);
    let closed = service::close_period(&pool, PeriodKind::Monthly, day("2026-11-10"), vec!["w1".into()], vec![])
        .await
        .unwrap();
    assert_eq!(closed.created[0].commission_on_credit, ON_CREDIT);
    // Un ciclo todavía en curso (hoy es 23-dic-2026 o posterior: el del 16-dic→15-ene) no se cierra.
    let open = service::close_period(&pool, PeriodKind::Monthly, day("2099-01-10"), vec!["w1".into()], vec![]).await;
    assert!(open.is_err());
}

#[sqlx::test(migrations = "./migrations")]
async fn cycle_validation_rejects_bad_input_in_spanish(pool: PgPool) {
    let bad = |mode: &str, days: Option<i32>, anchor: Option<&str>, pay_day: Option<i32>| {
        let dto = SavePayrollCycleDto { mode: mode.into(), days, anchor: anchor.map(day), pay_day };
        let pool = pool.clone();
        async move { service::save_cycle(&pool, dto).await.unwrap_err().to_string() }
    };
    assert!(bad("every_n_days", Some(0), Some("2026-01-01"), None).await.contains("entre 1 y 31"));
    assert!(bad("every_n_days", Some(32), Some("2026-01-01"), None).await.contains("entre 1 y 31"));
    assert!(bad("every_n_days", Some(15), None, None).await.contains("ancla"));
    assert!(bad("every_n_days", Some(15), Some("1990-01-01"), None).await.contains("ancla"));
    assert!(bad("pay_day", None, None, Some(0)).await.contains("entre 1 y 28"));
    assert!(bad("pay_day", None, None, Some(29)).await.contains("entre 1 y 28"));
    assert!(bad("pay_day", None, None, None).await.contains("entre 1 y 28"));
    assert!(bad("semanal", None, None, None).await.contains("ciclo"));
    assert_eq!(service::get_settings(&pool).await.unwrap().cycle_mode, "calendar");
    // Volver a calendario limpia el resto.
    cycle(&pool, "every_n_days", Some(10), Some("2026-01-01"), None).await;
    cycle(&pool, "calendar", Some(10), Some("2026-01-01"), Some(3)).await;
    let s = service::get_settings(&pool).await.unwrap();
    assert_eq!((s.cycle_mode.as_str(), s.cycle_days, s.cycle_anchor, s.cycle_pay_day), ("calendar", None, None, None));
}

#[sqlx::test(migrations = "./migrations")]
async fn due_notice_appears_five_days_before_the_pay_day(pool: PgPool) {
    seed(&pool).await;
    biweekly_rules(&pool).await;
    worker(&pool, "w1", SALARY, true, 0).await;
    worker(&pool, "w2", SALARY, false, 0).await;
    worker(&pool, "w3", 0, false, 0).await; // sin sueldo ni comisión: no cuenta
    // Sin ciclo configurado: nunca hay aviso.
    assert_eq!(service::payroll_due_notice(&pool, day("2026-11-27")).await.unwrap(), None);

    cycle(&pool, "pay_day", None, None, Some(28)).await; // ciclo 29-oct → 28-nov
    let n = service::payroll_due_notice(&pool, day("2026-11-23")).await.unwrap().unwrap();
    assert_eq!((n.pay_date, n.days_left, n.people_unsettled), (day("2026-11-28"), 5, 2));
    assert_eq!((n.cycle_start, n.cycle_end), (day("2026-10-29"), day("2026-11-28")));
    assert_eq!(service::payroll_due_notice(&pool, day("2026-11-22")).await.unwrap(), None); // faltan 6
    let hoy = service::payroll_due_notice(&pool, day("2026-11-28")).await.unwrap().unwrap();
    assert_eq!(hoy.days_left, 0);
    // El día siguiente ya es otro ciclo: faltan ~30 días.
    assert_eq!(service::payroll_due_notice(&pool, day("2026-11-29")).await.unwrap(), None);

    // Cerrar a w1 baja la cuenta de pendientes.
    service::close_period(&pool, PeriodKind::Biweekly, day("2026-11-10"), vec!["w1".into()], vec![])
        .await
        .unwrap();
    let n = service::payroll_due_notice(&pool, day("2026-11-26")).await.unwrap().unwrap();
    assert_eq!((n.days_left, n.people_unsettled), (2, 1));

    // Cada N días: ancla 1-nov, N=15 → ciclo 16-nov → 30-nov.
    cycle(&pool, "every_n_days", Some(15), Some("2026-11-01"), None).await;
    let n = service::payroll_due_notice(&pool, day("2026-11-25")).await.unwrap().unwrap();
    assert_eq!((n.pay_date, n.days_left), (day("2026-11-30"), 5));
}

#[sqlx::test(migrations = "./migrations")]
async fn migration_088_is_idempotent(pool: PgPool) {
    let sql = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/migrations/088_nomina_periodos.sql")).unwrap();
    sqlx::raw_sql(&sql).execute(&pool).await.unwrap();
    sqlx::raw_sql(&sql).execute(&pool).await.unwrap();
    assert_eq!(service::get_settings(&pool).await.unwrap().cycle_mode, "calendar");
}
