//! Pago al personal (migración 064): sueldo base + comisión sobre las ventas
//! entregadas y no anuladas de cada persona. Estas pruebas fijan el dinero:
//! decimales, anuladas, períodos que cruzan mes y año (hora de Bogotá), sueldo
//! prorrateado, cero ventas, comisión 0 %, cierre repetido y cambio de % después
//! de cerrar.

use std::borrow::Cow;

use chrono::NaiveDate;
use pos_lib::modules::payroll::calc::{PeriodKind, ProrationConfig, ProrationMethod};
use pos_lib::modules::payroll::service::{
    self, SavePayrollProfileDto, SavePayrollSettingsDto,
};
use pos_lib::modules::returns::{
    dto::{CreateReturnDto, ReturnItemDto, VoidReturnDto},
    models::{ReturnDestination, ReturnReason},
    service as returns_service,
};
use uuid::Uuid;
use pos_lib::modules::sales::workday_import::import_workday_sales;
use serde_json::{json, Value};
use sqlx::{migrate::Migrator, PgPool};

const BARCODE: &str = "7700000000043";
const PRICE: i64 = 420_000; // $ 4.200

fn day(text: &str) -> NaiveDate {
    text.parse().unwrap()
}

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
         VALUES ($1, '{}'::jsonb, $2, $3, 1000)",
    )
    .bind(product_id)
    .bind(BARCODE)
    .bind(PRICE)
    .execute(pool)
    .await
    .unwrap();
}

/// Jornada de `worker` con una venta de `quantity` unidades a la hora local `time`.
fn workday(worker: &str, date: &str, time: &str, quantity: i64, barcode: &str) -> Value {
    let stamp = format!("{}{}", date.replace('-', ""), time.replace(':', ""));
    let total = PRICE * quantity;
    let store = format!("local:store-{worker}");
    json!({
        "schema_version": 1,
        "export_id": format!("exp-shift-{worker}-{stamp}"),
        "exported_at": format!("{date}T23:59:00-05:00"),
        "source": { "application": "CashFlow-POS", "device_id": format!("movil-{worker}") },
        "worker": { "id": worker, "name": format!("Vendedor {worker}") },
        "route": null,
        "shift": {
            "id": format!("shift-{worker}-{stamp}"),
            "opened_at": format!("{date}T08:00:00-05:00"),
            "closed_at": format!("{date}T23:59:00-05:00"),
            "timezone": "America/Bogota",
            "start_location": null, "end_location": null, "breaks": []
        },
        "cash": null,
        "customers_registered": [{
            "key": store, "registered_at": format!("{date}T08:00:00-05:00"),
            "name": format!("Tienda de {worker}"), "document_type": null, "document_number": null,
            "phone": null, "email": null, "address": "Calle 4", "city": "La Mesa",
            "location": { "latitude": 4.63, "longitude": -74.45 }, "created_by_worker_id": worker
        }],
        "visits": [{
            "id": format!("visit-{worker}-{stamp}"), "sequence": 1, "planned_stop": null,
            "customer_key": store, "customer_name": format!("Tienda de {worker}"),
            "arrived_at": format!("{date}T09:00:00-05:00"), "departed_at": null,
            "checkin_method": "manual", "location": null, "outcome": "invoiced",
            "no_sale_reason": null, "notes": null
        }],
        "sales": [{
            "id": format!("sale-{worker}-{stamp}"), "invoice": format!("{worker}-{stamp}"),
            "visit_id": format!("visit-{worker}-{stamp}"), "customer_key": store,
            "created_at": format!("{date}T{time}:00-05:00"), "observations": null,
            "status": "completed", "subtotal": total, "discount": 0, "tax": 0, "total": total,
            "items": [{
                "barcode": barcode, "name": "Gomitas Trululu 80 g", "quantity": quantity,
                "unit_price": PRICE, "discount": 0, "tax": 0, "subtotal": total
            }],
            "payments": [{ "method": "cash", "amount": total }]
        }],
        "summary": { "visits_count": 1, "sales_count": 1, "sales_total": total }
    })
}

async fn sell(pool: &PgPool, worker: &str, date: &str, time: &str, quantity: i64) {
    import_workday_sales(pool, workday(worker, date, time, quantity, BARCODE))
        .await
        .unwrap();
}

async fn profile(pool: &PgPool, worker: &str, salary: i64, period: &str, commission: bool, bps: Option<i32>) {
    sqlx::query("INSERT INTO field_workers (id, name) VALUES ($1, $1) ON CONFLICT DO NOTHING")
        .bind(worker)
        .execute(pool)
        .await
        .unwrap();
    service::save_profile(
        pool,
        SavePayrollProfileDto {
            worker_id: worker.into(),
            base_salary: salary,
            salary_period: period.into(),
            receives_commission: commission,
            commission_bps: bps,
        },
    )
    .await
    .unwrap();
}

fn settings_dto(method: &str, weekly: i32, biweekly: i32, monthly: i32) -> SavePayrollSettingsDto {
    SavePayrollSettingsDto {
        period_kind: "monthly".into(),
        default_commission_bps: 150,
        proration_method: method.into(),
        days_weekly: weekly,
        days_biweekly: biweekly,
        days_monthly: monthly,
    }
}

/// Venta importada de `worker` el día local `date`: (id de la venta, id de su renglón).
async fn sale_of(pool: &PgPool, worker: &str, date: &str) -> (i32, i32) {
    sqlx::query_as(
        "SELECT s.id, (SELECT MIN(id) FROM sale_items WHERE sale_id = s.id)
         FROM sales s
         JOIN imported_workday_sales i ON i.sale_id = s.id
         JOIN workday_sales_imports x ON x.device_id = i.device_id AND x.export_id = i.source_export_id
         WHERE x.worker_id = $1 AND (s.created_at AT TIME ZONE 'America/Bogota')::DATE = $2::DATE",
    )
    .bind(worker)
    .bind(date)
    .fetch_one(pool)
    .await
    .unwrap()
}

/// Devolución confirmada de `quantity` unidades de esa venta, con fecha `date`,
/// REGISTRADA ahora (la nómina cuenta el momento del registro, no la fecha elegida).
async fn give_back_now(pool: &PgPool, sale_id: i32, item_id: i32, quantity: i32, date: &str) -> i64 {
    returns_service::create_return(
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
                quantity,
                quantity_milli: None,
                destination: ReturnDestination::Restock,
            }],
            created_by: Some("nomina-test".into()),
        },
    )
    .await
    .unwrap()
    .header
    .id
}

/// Igual, pero simula que se registró ese día (mediodía de Bogotá).
async fn give_back(pool: &PgPool, sale_id: i32, item_id: i32, quantity: i32, date: &str) -> i64 {
    let id = give_back_now(pool, sale_id, item_id, quantity, date).await;
    sqlx::query("UPDATE sale_returns SET created_at = ($2 || ' 12:00')::TIMESTAMP AT TIME ZONE 'America/Bogota' WHERE id = $1")
        .bind(id)
        .bind(date)
        .execute(pool)
        .await
        .unwrap();
    id
}

async fn line(pool: &PgPool, kind: PeriodKind, on: &str, worker: &str) -> service::PayrollLine {
    let preview = service::preview(pool, kind, day(on)).await.unwrap();
    preview
        .lines
        .into_iter()
        .find(|l| l.worker_id == worker)
        .unwrap_or_else(|| panic!("{worker} no aparece"))
}

#[sqlx::test(migrations = "./migrations")]
async fn nothing_is_preloaded_and_defaults_are_the_agreed_ones(pool: PgPool) {
    let s = service::get_settings(&pool).await.unwrap();
    assert_eq!(s.period_kind, "monthly");
    assert_eq!(s.default_commission_bps, 150);
    assert_eq!(
        (s.proration_method.as_str(), s.days_weekly, s.days_biweekly, s.days_monthly),
        ("commercial", 7, 15, 30)
    );
    seed(&pool).await;
    sell(&pool, "w1", "2026-11-03", "10:00", 1).await;
    // Sin perfil: sueldo 0, no recibe comisión → nada que pagar, aunque haya ventas.
    let l = line(&pool, PeriodKind::Monthly, "2026-11-15", "w1").await;
    assert_eq!((l.base_salary, l.configured, l.receives_commission), (0, false, false));
    assert_eq!((l.sales_count, l.sales_total), (1, PRICE));
    assert_eq!((l.commission_amount, l.total_pay), (0, 0));
}

#[sqlx::test(migrations = "./migrations")]
async fn commission_is_exact_and_voided_sales_do_not_count(pool: PgPool) {
    seed(&pool).await;
    for (d, q) in [("2026-11-02", 1), ("2026-11-03", 2), ("2026-11-04", 3)] {
        sell(&pool, "w1", d, "10:00", q).await;
    }
    profile(&pool, "w1", 0, "monthly", true, None).await;
    let l = line(&pool, PeriodKind::Monthly, "2026-11-30", "w1").await;
    assert_eq!((l.sales_count, l.sales_total), (3, PRICE * 6));
    // 1,5 % de $ 25.200 = $ 378.
    assert_eq!((l.commission_bps, l.own_commission), (150, false));
    assert_eq!(l.commission_amount, 37_800);
    assert_eq!(l.total_pay, 37_800);

    // Se anula la venta de 2 unidades.
    sqlx::query(
        "UPDATE sales SET status = 'cancelled', voided_at = NOW(), voided_by = 'test',
                void_reason = 'prueba' WHERE total = $1",
    )
    .bind(PRICE * 2)
    .execute(&pool)
    .await
    .unwrap();
    let l = line(&pool, PeriodKind::Monthly, "2026-11-30", "w1").await;
    assert_eq!((l.sales_count, l.sales_total), (2, PRICE * 4));
    assert_eq!(l.commission_amount, 25_200); // 1,5 % de $ 16.800 = $ 252
}

#[sqlx::test(migrations = "./migrations")]
async fn rounding_follows_the_currency_precision(pool: PgPool) {
    seed(&pool).await;
    // 7 unidades: $ 29.400 × 1,5 % = $ 441 exacto; con 1,25 %: $ 367,50 → 368 (COP).
    sell(&pool, "w1", "2026-11-03", "10:00", 7).await;
    profile(&pool, "w1", 0, "monthly", true, Some(125)).await;
    let l = line(&pool, PeriodKind::Monthly, "2026-11-10", "w1").await;
    assert_eq!((l.commission_bps, l.own_commission), (125, true));
    assert_eq!(l.commission_amount, 36_800);
    // Con dos decimales ya no se redondea al peso.
    sqlx::query("UPDATE app_settings SET currency_decimals = 2 WHERE id = 1")
        .execute(&pool)
        .await
        .unwrap();
    let l = line(&pool, PeriodKind::Monthly, "2026-11-10", "w1").await;
    assert_eq!(l.commission_amount, 36_750);
    assert!(l.formula.contains("1,25 %"), "{}", l.formula);
}

#[sqlx::test(migrations = "./migrations")]
async fn periods_cross_month_and_year_in_bogota_time(pool: PgPool) {
    seed(&pool).await;
    // 23:30 del 31-dic en Bogotá = 04:30 UTC del 1-ene: pertenece a diciembre.
    sell(&pool, "w1", "2025-12-31", "23:30", 1).await;
    // 00:30 del 1-ene en Bogotá: enero.
    sell(&pool, "w1", "2026-01-01", "00:30", 2).await;
    sell(&pool, "w1", "2025-12-29", "09:00", 3).await; // lunes
    sell(&pool, "w1", "2026-01-04", "18:00", 4).await; // domingo
    sell(&pool, "w1", "2026-01-05", "09:00", 5).await; // ya es otra semana
    profile(&pool, "w1", 0, "monthly", true, None).await;

    let dec = line(&pool, PeriodKind::Monthly, "2025-12-15", "w1").await;
    assert_eq!((dec.sales_count, dec.sales_total), (2, PRICE * 4)); // 29-dic y 31-dic
    let jan = line(&pool, PeriodKind::Monthly, "2026-01-20", "w1").await;
    assert_eq!((jan.sales_count, jan.sales_total), (3, PRICE * 11));
    // Semana lunes 29-dic-2025 a domingo 4-ene-2026: cruza mes y año.
    let preview = service::preview(&pool, PeriodKind::Weekly, day("2026-01-01")).await.unwrap();
    assert_eq!((preview.period_start, preview.period_end), (day("2025-12-29"), day("2026-01-04")));
    let week = preview.lines.iter().find(|l| l.worker_id == "w1").unwrap();
    assert_eq!((week.sales_count, week.sales_total), (4, PRICE * 10));
    // Quincenas.
    let q2 = line(&pool, PeriodKind::Biweekly, "2025-12-20", "w1").await;
    assert_eq!(q2.sales_total, PRICE * 4);
}

#[sqlx::test(migrations = "./migrations")]
async fn salary_is_prorated_when_the_period_is_shorter(pool: PgPool) {
    seed(&pool).await;
    sell(&pool, "w1", "2026-11-03", "10:00", 1).await;
    // $ 1.500.000 mensual.
    profile(&pool, "w1", 150_000_000, "monthly", false, None).await;
    let month = line(&pool, PeriodKind::Monthly, "2026-11-10", "w1").await;
    assert_eq!((month.base_amount, month.total_pay), (150_000_000, 150_000_000));
    let half = line(&pool, PeriodKind::Biweekly, "2026-11-10", "w1").await;
    assert_eq!((half.proration_num, half.proration_den), (15, 30));
    assert_eq!(half.base_amount, 75_000_000);
    let week = line(&pool, PeriodKind::Weekly, "2026-11-10", "w1").await;
    assert_eq!(week.base_amount, 35_000_000); // 7/30
    // Febrero (28 días) paga el sueldo mensual completo.
    let feb = line(&pool, PeriodKind::Monthly, "2027-02-10", "w1").await;
    assert_eq!(feb.base_amount, 150_000_000);
    // Sueldo + comisión.
    profile(&pool, "w1", 150_000_000, "monthly", true, Some(0)).await;
    let zero = line(&pool, PeriodKind::Monthly, "2026-11-10", "w1").await;
    assert_eq!((zero.commission_amount, zero.total_pay), (0, 150_000_000));
    profile(&pool, "w1", 150_000_000, "monthly", true, None).await;
    let both = line(&pool, PeriodKind::Monthly, "2026-11-10", "w1").await;
    assert_eq!(both.total_pay, 150_000_000 + 6_300); // 1,5 % de $ 4.200 = $ 63
}

#[sqlx::test(migrations = "./migrations")]
async fn no_vat_anywhere_the_commission_is_always_on_the_sale_total(pool: PgPool) {
    seed(&pool).await;
    sell(&pool, "w1", "2026-11-03", "10:00", 1).await;
    // Datos viejos con una columna de IVA: la nómina la ignora (nunca hay IVA en la app).
    sqlx::query("UPDATE sales SET tax = 67_227").execute(&pool).await.unwrap();
    profile(&pool, "w1", 0, "monthly", true, None).await;
    let l = line(&pool, PeriodKind::Monthly, "2026-11-03", "w1").await;
    assert_eq!(l.sales_total, PRICE);
    assert!(!l.formula.contains("IVA"), "{}", l.formula);
    let json = serde_json::to_string(&service::preview(&pool, PeriodKind::Monthly, day("2026-11-03")).await.unwrap()).unwrap();
    assert!(!json.contains("basis") && !json.contains("net_of_tax"), "{json}");
}

#[sqlx::test(migrations = "./migrations")]
async fn validations_reject_bad_input(pool: PgPool) {
    seed(&pool).await;
    sell(&pool, "w1", "2026-11-03", "10:00", 1).await;
    let dto = |salary: i64, bps: Option<i32>, period: &str| SavePayrollProfileDto {
        worker_id: "w1".into(),
        base_salary: salary,
        salary_period: period.into(),
        receives_commission: true,
        commission_bps: bps,
    };
    assert!(service::save_profile(&pool, dto(-1, None, "monthly")).await.is_err());
    assert!(service::save_profile(&pool, dto(0, Some(10_001), "monthly")).await.is_err());
    assert!(service::save_profile(&pool, dto(0, Some(-1), "monthly")).await.is_err());
    assert!(service::save_profile(&pool, dto(0, None, "diario")).await.is_err());
    assert!(service::save_profile(&pool, dto(i64::MAX, None, "monthly")).await.is_err());
    assert!(service::save_profile(&pool, dto(0, Some(10_000), "monthly")).await.is_ok());
    let mut other = dto(0, None, "monthly");
    other.worker_id = "nadie".into();
    assert!(service::save_profile(&pool, other).await.is_err());
    let bad = |bps: i32, method: &str| SavePayrollSettingsDto {
        default_commission_bps: bps,
        ..settings_dto(method, 7, 15, 30)
    };
    assert!(service::save_settings(&pool, bad(10_100, "commercial")).await.is_err());
    assert!(service::save_settings(&pool, bad(150, "otro")).await.is_err());
    assert!(service::save_settings(&pool, bad(0, "commercial")).await.is_ok());
    // Días fuera de 1..=366 se rechazan.
    assert!(service::save_settings(&pool, settings_dto("commercial", 0, 15, 30)).await.is_err());
    assert!(service::save_settings(&pool, settings_dto("commercial", 7, 15, 367)).await.is_err());
    assert!(service::save_settings(&pool, settings_dto("calendar", 7, 15, 30)).await.is_ok());
}

#[sqlx::test(migrations = "./migrations")]
async fn closing_is_idempotent_and_changing_the_percent_does_not_rewrite_the_past(pool: PgPool) {
    seed(&pool).await;
    sell(&pool, "w1", "2026-11-03", "10:00", 2).await;
    profile(&pool, "w1", 150_000_000, "monthly", true, None).await;
    profile(&pool, "w2", 0, "monthly", false, None).await; // sin configurar
    sell(&pool, "w2", "2026-11-03", "10:00", 1).await;

    let first = service::close_period(
        &pool,
        PeriodKind::Monthly,
        day("2026-11-15"),
        vec!["w1".into(), "w2".into()],
        vec!["Faltan jornadas de prueba".into()],
    )
    .await
    .unwrap();
    assert_eq!(first.created.len(), 1);
    assert_eq!(first.not_configured.len(), 1);
    let saved = &first.created[0];
    assert_eq!(saved.total_pay, 150_000_000 + 12_600);
    assert_eq!(saved.commission_bps, 150);
    assert!(saved.formula.contains("1,5 %"));
    assert_eq!(saved.warnings[0], "Faltan jornadas de prueba");

    // Repetir el cierre no duplica ni cambia nada.
    let again = service::close_period(
        &pool, PeriodKind::Monthly, day("2026-11-01"), vec!["w1".into()], vec![],
    )
    .await
    .unwrap();
    assert!(again.created.is_empty());
    assert_eq!(again.already_closed.len(), 1);
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM payroll_settlements")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(count, 1);

    // Cambian el porcentaje y el sueldo, y entra una venta tardía: lo cerrado no se mueve.
    profile(&pool, "w1", 200_000_000, "monthly", true, Some(500)).await;
    sell(&pool, "w1", "2026-11-20", "10:00", 10).await;
    let after = line(&pool, PeriodKind::Monthly, "2026-11-15", "w1").await;
    assert_eq!(after.total_pay, saved.total_pay);
    assert_eq!(after.commission_bps, 150);
    assert!(after.settlement.is_some());
    // El mes siguiente sí usa el porcentaje nuevo.
    sell(&pool, "w1", "2026-12-01", "10:00", 10).await;
    let dec = line(&pool, PeriodKind::Monthly, "2026-12-01", "w1").await;
    assert_eq!(dec.commission_bps, 500);
}

#[sqlx::test(migrations = "./migrations")]
async fn open_and_overlapping_periods_cannot_be_closed(pool: PgPool) {
    seed(&pool).await;
    profile(&pool, "w1", 150_000_000, "monthly", false, None).await;
    sell(&pool, "w1", "2026-10-03", "10:00", 1).await;
    // El mes en curso no se cierra.
    let today: NaiveDate = sqlx::query_scalar(
        "SELECT (NOW() AT TIME ZONE 'America/Bogota')::DATE",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(service::close_period(&pool, PeriodKind::Monthly, today, vec!["w1".into()], vec![])
        .await
        .is_err());
    // Persona inexistente / lista vacía.
    assert!(service::close_period(&pool, PeriodKind::Monthly, day("2026-10-10"), vec![], vec![])
        .await
        .is_err());
    // Se cierra octubre mensual; luego la semana del 5 al 11 de octubre se cruza.
    service::close_period(&pool, PeriodKind::Monthly, day("2026-10-10"), vec!["w1".into()], vec![])
        .await
        .unwrap();
    let err = service::close_period(&pool, PeriodKind::Weekly, day("2026-10-07"), vec!["w1".into()], vec![])
        .await
        .unwrap_err();
    assert!(err.to_string().contains("se cruza"), "{err}");
}

#[sqlx::test(migrations = "./migrations")]
async fn paying_is_recorded_once_and_closed_rows_are_immutable(pool: PgPool) {
    seed(&pool).await;
    profile(&pool, "w1", 150_000_000, "monthly", false, None).await;
    let closed = service::close_period(
        &pool, PeriodKind::Monthly, day("2026-10-10"), vec!["w1".into()], vec![],
    )
    .await
    .unwrap();
    let id = closed.created[0].id;
    assert!(service::mark_paid(&pool, id, day("2999-01-01"), None).await.is_err(), "fecha futura");
    let paid = service::mark_paid(&pool, id, day("2026-11-02"), Some("  Transferencia  ".into()))
        .await
        .unwrap();
    assert_eq!(paid.paid_on, Some(day("2026-11-02")));
    assert_eq!(paid.paid_note.as_deref(), Some("Transferencia"));
    assert!(service::mark_paid(&pool, id, day("2026-11-03"), None).await.is_err(), "ya pagada");
    assert!(service::mark_paid(&pool, 999_999, day("2026-11-03"), None).await.is_err());

    // La base lo impide aunque alguien lo intente por SQL.
    assert!(sqlx::query("UPDATE payroll_settlements SET total_pay = total_pay + 1, base_amount = base_amount + 1")
        .execute(&pool).await.is_err());
    assert!(sqlx::query("UPDATE payroll_settlements SET paid_note = 'otra'")
        .execute(&pool).await.is_err());
    assert!(sqlx::query("DELETE FROM payroll_settlements").execute(&pool).await.is_err());
    // Una liquidación sin pagar solo admite anotar el pago, no cambiar cifras.
    profile(&pool, "w2", 100, "monthly", false, None).await;
    let other = service::close_period(
        &pool, PeriodKind::Monthly, day("2026-09-10"), vec!["w2".into()], vec![],
    )
    .await
    .unwrap();
    let oid = other.created[0].id;
    assert!(sqlx::query("UPDATE payroll_settlements SET total_pay = 0, base_amount = 0 WHERE id = $1")
        .bind(oid).execute(&pool).await.is_err());
    let history = service::list_settlements(&pool, 50).await.unwrap();
    assert_eq!(history.len(), 2);
    assert_eq!(history[0].period_start, day("2026-10-01"));
}

#[sqlx::test(migrations = "./migrations")]
async fn pending_workdays_are_reported(pool: PgPool) {
    seed(&pool).await;
    profile(&pool, "w1", 150_000_000, "monthly", true, None).await;
    // Producto desconocido: la jornada llega pero queda por resolver.
    import_workday_sales(&pool, workday("w1", "2026-10-09", "10:00", 5, "0000000000000"))
        .await
        .unwrap();
    let l = line(&pool, PeriodKind::Monthly, "2026-10-09", "w1").await;
    assert_eq!(l.pending_workdays, 1);
    let closed = service::close_period(
        &pool, PeriodKind::Monthly, day("2026-10-09"), vec!["w1".into()], vec![],
    )
    .await
    .unwrap();
    let warnings = closed.created[0].warnings.to_string();
    assert!(warnings.contains("por resolver"), "{warnings}");
}

async fn returns_of(pool: &PgPool, worker: &str, from: &str, to: &str) -> i64 {
    let mut conn = pool.acquire().await.unwrap();
    service::devoluciones_del_periodo(&mut conn, worker, day(from), day(to))
        .await
        .unwrap()
}

/// Las devoluciones restan por la vendedora que HIZO la venta (no por el entregador).
#[sqlx::test(migrations = "./migrations")]
async fn returns_are_subtracted_from_the_seller_who_made_the_sale(pool: PgPool) {
    seed(&pool).await;
    sell(&pool, "w1", "2026-11-03", "10:00", 3).await;
    sell(&pool, "w2", "2026-11-04", "10:00", 2).await;
    profile(&pool, "w1", 0, "monthly", true, None).await;
    profile(&pool, "w2", 0, "monthly", true, None).await;
    let (s1, i1) = sale_of(&pool, "w1", "2026-11-03").await;
    let (s2, i2) = sale_of(&pool, "w2", "2026-11-04").await;
    give_back(&pool, s1, i1, 1, "2026-11-10").await;
    assert_eq!(returns_of(&pool, "w1", "2026-11-01", "2026-11-30").await, PRICE);
    assert_eq!(returns_of(&pool, "w2", "2026-11-01", "2026-11-30").await, 0);
    // Rango: fuera del período no cuenta; los extremos sí.
    assert_eq!(returns_of(&pool, "w1", "2026-11-11", "2026-11-30").await, 0);
    assert_eq!(returns_of(&pool, "w1", "2026-11-10", "2026-11-10").await, PRICE);
    // Otra devolución de w2 y una anulada: solo la confirmada resta.
    give_back(&pool, s2, i2, 1, "2026-11-05").await;
    assert_eq!(returns_of(&pool, "w2", "2026-11-01", "2026-11-30").await, PRICE);
    let voided = give_back(&pool, s2, i2, 1, "2026-11-06").await;
    returns_service::void_return(
        &pool,
        voided,
        VoidReturnDto { reason: "Error de captura".into(), performed_by: None },
    )
    .await
    .unwrap();
    assert_eq!(returns_of(&pool, "w2", "2026-11-01", "2026-11-30").await, PRICE, "la anulada no resta");
    // Una venta anulada después sale del total de ventas y de las devoluciones (no se resta dos veces).
    let l = line(&pool, PeriodKind::Monthly, "2026-11-15", "w1").await;
    assert_eq!((l.sales_total, l.returns_total, l.commission_base), (PRICE * 3, PRICE, PRICE * 2));
    assert_eq!(l.commission_amount, 12_600); // 1,5 % de $ 8.400
    assert!(l.formula.contains("devoluciones"), "{}", l.formula);
}

/// Prorrateo ajustable: se configura, se prueba en vista previa y queda congelado en cada liquidación.
#[sqlx::test(migrations = "./migrations")]
async fn proration_is_adjustable_and_frozen_inside_each_closed_settlement(pool: PgPool) {
    seed(&pool).await;
    profile(&pool, "w1", 150_000_000, "monthly", false, None).await;

    // Vista previa (sin guardar): $ 1.500.000 mensual pagado por quincena.
    let preview = |method: ProrationMethod, days: (i32, i32, i32), on: &str| {
        let pool = pool.clone();
        let on = day(on);
        async move {
            service::preview_proration(
                &pool,
                150_000_000,
                PeriodKind::Monthly,
                PeriodKind::Biweekly,
                ProrationConfig { method, weekly: days.0, biweekly: days.1, monthly: days.2 },
                on,
            )
            .await
            .unwrap()
        }
    };
    let p = preview(ProrationMethod::Commercial, (7, 15, 30), "2026-11-03").await;
    assert_eq!((p.proration_num, p.proration_den, p.amount), (15, 30, 75_000_000));
    let p = preview(ProrationMethod::Commercial, (7, 15, 31), "2026-11-03").await;
    assert_eq!((p.proration_num, p.proration_den, p.amount), (15, 31, 72_580_600));
    let p = preview(ProrationMethod::Calendar, (7, 15, 30), "2026-12-20").await;
    assert_eq!((p.proration_num, p.proration_den, p.amount), (16, 31, 77_419_400));
    // Los días inválidos se rechazan también en la vista previa.
    assert!(service::preview_proration(
        &pool, 1, PeriodKind::Monthly, PeriodKind::Weekly,
        ProrationConfig { method: ProrationMethod::Commercial, weekly: 0, biweekly: 15, monthly: 30 },
        day("2026-11-03"),
    ).await.is_err());

    // Se guarda 7/15/31 y se cierra la primera quincena de noviembre.
    service::save_settings(&pool, settings_dto("commercial", 7, 15, 31)).await.unwrap();
    let l = line(&pool, PeriodKind::Biweekly, "2026-11-03", "w1").await;
    assert_eq!((l.proration_num, l.proration_den, l.base_amount), (15, 31, 72_580_600));
    assert!(l.formula.contains("15/31 días comerciales"), "{}", l.formula);
    let closed = service::close_period(
        &pool, PeriodKind::Biweekly, day("2026-11-03"), vec!["w1".into()], vec![],
    )
    .await
    .unwrap();
    let saved = &closed.created[0];
    assert_eq!(saved.proration_method, "commercial");
    assert_eq!(saved.proration_config["monthly"], 31);
    assert_eq!((saved.proration_num, saved.proration_den), (15, 31));

    // Se cambia a días reales: lo cerrado no se mueve y la quincena siguiente usa el calendario.
    service::save_settings(&pool, settings_dto("calendar", 7, 15, 30)).await.unwrap();
    let again = line(&pool, PeriodKind::Biweekly, "2026-11-03", "w1").await;
    assert_eq!((again.base_amount, again.proration_method.as_str()), (72_580_600, "commercial"));
    let second = line(&pool, PeriodKind::Biweekly, "2026-11-20", "w1").await;
    assert_eq!((second.proration_num, second.proration_den, second.proration_method.as_str()), (15, 30, "calendar"));
    let dec = line(&pool, PeriodKind::Biweekly, "2026-12-20", "w1").await;
    assert_eq!((dec.proration_num, dec.proration_den), (16, 31));
    let closed2 = service::close_period(
        &pool, PeriodKind::Biweekly, day("2026-11-20"), vec!["w1".into()], vec![],
    )
    .await
    .unwrap();
    assert_eq!(closed2.created[0].proration_config["method"], "calendar");
    assert!(closed2.created[0].formula.contains("días reales del calendario"));

    // La configuración guardada en la liquidación es inmutable.
    assert!(sqlx::query("UPDATE payroll_settlements SET proration_config = '{}'::JSONB")
        .execute(&pool).await.is_err());
    assert!(sqlx::query("UPDATE payroll_settlements SET proration_method = 'calendar'")
        .execute(&pool).await.is_err());
}

/// Toda venta completada atribuible cuenta; la que no se puede atribuir se avisa con su cifra.
#[sqlx::test(migrations = "./migrations")]
async fn commission_uses_all_attributable_sales_and_reports_the_unattributed(pool: PgPool) {
    seed(&pool).await;
    // w1 trae ventas en dos jornadas y desde dos celulares distintos.
    sell(&pool, "w1", "2026-11-03", "10:00", 1).await;
    sell(&pool, "w1", "2026-11-03", "15:00", 2).await;
    sell(&pool, "w1", "2026-11-20", "11:00", 4).await;
    profile(&pool, "w1", 0, "monthly", true, None).await;
    // Una venta hecha en esta computadora, sin vendedor, y una anulada de w1.
    sqlx::query(
        "INSERT INTO sales (subtotal, total, status, created_by, created_at)
         VALUES (500_000, 500_000, 'completed', 'caja', '2026-11-05T10:00:00-05:00')",
    )
    .execute(&pool)
    .await
    .unwrap();
    sell(&pool, "w1", "2026-11-25", "09:00", 8).await;
    sqlx::query(
        "UPDATE sales SET status = 'cancelled', voided_at = NOW(), voided_by = 't', void_reason = 'x'
         WHERE total = $1",
    )
    .bind(PRICE * 8)
    .execute(&pool)
    .await
    .unwrap();
    let preview = service::preview(&pool, PeriodKind::Monthly, day("2026-11-15")).await.unwrap();
    let l = preview.lines.iter().find(|l| l.worker_id == "w1").unwrap();
    assert_eq!((l.sales_count, l.sales_total), (3, PRICE * 7));
    assert_eq!((preview.unattributed_count, preview.unattributed_total), (1, 500_000));
    // Otro mes sin ventas sin vendedor: cero.
    let other = service::preview(&pool, PeriodKind::Monthly, day("2026-10-15")).await.unwrap();
    assert_eq!((other.unattributed_count, other.unattributed_total), (0, 0));
}

/// Extremo a extremo: ventas importadas → devolución confirmada → liquidación con comisión neta y prorrateo.
#[sqlx::test(migrations = "./migrations")]
async fn end_to_end_imported_sales_return_and_settlement_with_configured_proration(pool: PgPool) {
    seed(&pool).await;
    service::save_settings(&pool, settings_dto("commercial", 7, 15, 31)).await.unwrap();
    profile(&pool, "w1", 150_000_000, "monthly", true, None).await;
    profile(&pool, "w2", 0, "monthly", true, None).await;
    sell(&pool, "w1", "2026-11-03", "10:00", 3).await;
    sell(&pool, "w1", "2026-11-20", "10:00", 2).await; // segunda quincena: no entra
    sell(&pool, "w2", "2026-11-04", "10:00", 1).await;
    let (s1, i1) = sale_of(&pool, "w1", "2026-11-03").await;
    let (s2, i2) = sale_of(&pool, "w2", "2026-11-04").await;
    give_back(&pool, s1, i1, 1, "2026-11-12").await; // de w1, dentro del período
    give_back(&pool, s2, i2, 1, "2026-11-12").await; // de w2: no descuenta a w1
    let late = give_back(&pool, s1, i1, 1, "2026-11-12").await;
    returns_service::void_return(&pool, late, VoidReturnDto { reason: "Error".into(), performed_by: None })
        .await
        .unwrap();

    let closed = service::close_period(
        &pool, PeriodKind::Biweekly, day("2026-11-10"), vec!["w1".into(), "w2".into()],
        vec!["Aviso de prueba".into()],
    )
    .await
    .unwrap();
    assert_eq!(closed.created.len(), 2);
    let w1 = closed.created.iter().find(|s| s.worker_id == "w1").unwrap();
    // Sueldo: $ 1.500.000 × 15/31 = $ 725.806,45 → 725.806 (pesos).
    assert_eq!((w1.proration_num, w1.proration_den, w1.base_amount), (15, 31, 72_580_600));
    // Ventas $ 12.600; devuelto $ 4.200; base $ 8.400; 1,5 % = $ 126.
    assert_eq!((w1.sales_count, w1.sales_total, w1.returns_total), (1, PRICE * 3, PRICE));
    assert_eq!((w1.commission_base, w1.commission_amount), (PRICE * 2, 12_600));
    assert_eq!(w1.total_pay, 72_580_600 + 12_600);
    assert!(w1.formula.contains("15/31 días comerciales") && w1.formula.contains("devoluciones"), "{}", w1.formula);
    assert_eq!(w1.proration_config["monthly"], 31);
    // w2 vendió y devolvió lo mismo: comisión 0, sin números negativos.
    let w2 = closed.created.iter().find(|s| s.worker_id == "w2").unwrap();
    assert_eq!((w2.commission_base, w2.commission_amount, w2.total_pay), (0, 0, 0));

    // Una devolución posterior no reescribe lo cerrado.
    give_back(&pool, s1, i1, 1, "2026-11-14").await;
    let after = line(&pool, PeriodKind::Biweekly, "2026-11-10", "w1").await;
    assert_eq!((after.returns_total, after.total_pay), (PRICE, w1.total_pay));
}

/// A1: una devolución registrada DESPUÉS del cierre, aunque lleve una fecha dentro del período
/// ya liquidado (inmutable), se descuenta en el período en que se registra, no se pierde.
#[sqlx::test(migrations = "./migrations")]
async fn a_return_dated_inside_a_closed_period_is_discounted_when_registered(pool: PgPool) {
    seed(&pool).await;
    profile(&pool, "w1", 0, "monthly", true, None).await;
    sell(&pool, "w1", "2026-11-03", "10:00", 3).await;
    let (s1, i1) = sale_of(&pool, "w1", "2026-11-03").await;
    let closed = service::close_period(&pool, PeriodKind::Monthly, day("2026-11-15"), vec!["w1".into()], vec![])
        .await
        .unwrap();
    assert_eq!(closed.created[0].returns_total, 0);

    // Hoy se registra una devolución con fecha de noviembre (válida: no es anterior a la venta).
    give_back_now(&pool, s1, i1, 1, "2026-11-28").await;

    assert_eq!(returns_of(&pool, "w1", "2026-11-01", "2026-11-30").await, 0, "no cae en el período cerrado");
    let today: NaiveDate = sqlx::query_scalar("SELECT (NOW() AT TIME ZONE 'America/Bogota')::DATE")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(returns_of(&pool, "w1", &today.to_string(), &today.to_string()).await, PRICE, "se descuenta hoy");
}

static ALL: Migrator = sqlx::migrate!("./migrations");

/// Una base con datos de una versión anterior (hasta 060) recibe la 064 sin
/// perder nada y con los valores por defecto acordados.
#[sqlx::test(migrations = false)]
async fn migrations_064_and_065_are_additive_on_an_existing_database(pool: PgPool) {
    let before = Migrator {
        migrations: Cow::Owned(ALL.iter().filter(|m| m.version <= 60).cloned().collect()),
        ..Migrator::DEFAULT
    };
    before.run(&pool).await.unwrap();
    sqlx::query("INSERT INTO field_workers (id, name) VALUES ('ana', 'Ana')")
        .execute(&pool)
        .await
        .unwrap();
    ALL.run(&pool).await.unwrap();
    let name: String = sqlx::query_scalar("SELECT name FROM field_workers WHERE id = 'ana'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(name, "Ana");
    let profiles: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM payroll_profiles")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(profiles, 0, "nada se precarga");
    let (kind, bps): (String, i32) =
        sqlx::query_as("SELECT period_kind, default_commission_bps FROM payroll_settings")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!((kind.as_str(), bps), ("monthly", 150));
    // 065: prorrateo por defecto 7/15/30 comerciales; base «total» sin IVA.
    let (method, w, b, m, basis): (String, i32, i32, i32, String) = sqlx::query_as(
        "SELECT proration_method, days_weekly, days_biweekly, days_monthly, commission_basis
         FROM payroll_settings",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!((method.as_str(), w, b, m, basis.as_str()), ("commercial", 7, 15, 30, "total"));
    assert!(sqlx::query("UPDATE payroll_settings SET days_monthly = 0").execute(&pool).await.is_err());
    assert!(sqlx::query("UPDATE payroll_settings SET proration_method = 'otro'").execute(&pool).await.is_err());
    // Las restricciones de la base también protegen.
    assert!(sqlx::query("UPDATE payroll_settings SET default_commission_bps = 10001")
        .execute(&pool).await.is_err());
    assert!(sqlx::query("INSERT INTO payroll_profiles (worker_id, base_salary) VALUES ('ana', -5)")
        .execute(&pool).await.is_err());
    assert!(sqlx::query("INSERT INTO payroll_profiles (worker_id, commission_bps) VALUES ('ana', 10_100)")
        .execute(&pool).await.is_err());
    assert!(sqlx::query("INSERT INTO payroll_settings (id) VALUES (2)").execute(&pool).await.is_err());
}
