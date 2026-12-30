//! ADM-21: calendario de pagos. UNA vista de lo que hay que pagar (nómina y deudas con proveedores) y
//! de lo que hay que cobrar (fiados), por fecha. SOLO LECTURA: no cambia nada, solo junta lo que ya
//! calculan nómina, deudas y fiados.

use chrono::{Duration, NaiveDate};
use serde::Serialize;
use sqlx::PgPool;
use tauri::State;

use crate::db::DbPool;
use crate::errors::app_error::AppError;
use crate::modules::payroll::calc::{self, CycleMode};
use crate::modules::payroll::service as payroll;

/// Días máximos que mira hacia adelante.
pub const MAX_DAYS: i64 = 90;
/// Pagos de deudas que se listan (el resto se dice en `debts_truncated`).
const MAX_DEBTS: i64 = 200;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum EntryKind {
    /// Pago de nómina (fin del ciclo configurado). Sin importe: se calcula al liquidar.
    Payroll,
    /// Deuda con un proveedor / acreedor (saldo pendiente).
    Debt,
    /// Fiados por cobrar que vencen ese día (o ya vencidos, agrupados).
    Fiado,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct CalendarEntry {
    pub kind: EntryKind,
    pub date: NaiveDate,
    pub title: String,
    /// Importe en centésimas; `None` en nómina (depende de la liquidación).
    pub amount: Option<i64>,
    /// Ya pasó la fecha sin pagarse / cobrarse.
    pub overdue: bool,
    /// Cantidad de deudas o fiados que junta la fila (1 en nómina y deudas).
    pub count: i64,
    /// Id de la deuda (solo `Debt`).
    pub debt_id: Option<i32>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PaymentsCalendar {
    pub today: NaiveDate,
    pub until: NaiveDate,
    pub entries: Vec<CalendarEntry>,
    /// Hay más deudas de las que se listan.
    pub debts_truncated: bool,
    /// Lo que se debe pagar (deudas) en la ventana, vencido incluido.
    pub to_pay_total: i64,
    /// Lo que se debe cobrar (fiados) en la ventana, vencido incluido.
    pub to_collect_total: i64,
}

/// Orden estable de la vista: por fecha; el mismo día, primero lo vencido, luego nómina, deudas, fiados.
pub fn sort_entries(entries: &mut [CalendarEntry]) {
    let rank = |kind: EntryKind| match kind {
        EntryKind::Payroll => 0,
        EntryKind::Debt => 1,
        EntryKind::Fiado => 2,
    };
    entries.sort_by(|a, b| {
        (a.date, !a.overdue, rank(a.kind), a.debt_id, &a.title).cmp(&(b.date, !b.overdue, rank(b.kind), b.debt_id, &b.title))
    });
}

/// Fechas de pago de nómina dentro de `[today, until]` (ciclos configurados; sin ciclo → ninguna).
pub fn payroll_dates(cfg: &calc::CycleConfig, today: NaiveDate, until: NaiveDate) -> Vec<NaiveDate> {
    let mut out = Vec::new();
    let mut day = today;
    while out.len() < 12 {
        let pay = calc::next_pay_date(cfg, day);
        if pay > until {
            break;
        }
        out.push(pay);
        day = pay + Duration::days(1);
    }
    out
}

pub async fn build(pool: &PgPool, days: i64) -> Result<PaymentsCalendar, AppError> {
    let days = days.clamp(1, MAX_DAYS);
    let today: NaiveDate = sqlx::query_scalar("SELECT debt_today()").fetch_one(pool).await?;
    let until = today + Duration::days(days);
    let mut entries: Vec<CalendarEntry> = Vec::new();

    // Nómina: solo con un ciclo configurado (en modo calendario no hay fecha de pago propia).
    let settings = payroll::get_settings(pool).await?;
    let cfg = settings.cycle_config()?;
    if cfg.mode != CycleMode::Calendar && cfg.validate().is_ok() {
        for pay in payroll_dates(&cfg, today, until) {
            let (start, end) = calc::cycle_bounds(&cfg, pay);
            let unsettled: i64 = sqlx::query_scalar(
                "SELECT COUNT(*)::BIGINT
                   FROM field_workers w
                   JOIN payroll_profiles p ON p.worker_id = w.id
                  WHERE w.is_active AND (p.base_salary > 0 OR p.receives_commission)
                    AND NOT EXISTS (SELECT 1 FROM payroll_settlements s
                                     WHERE s.worker_id = w.id AND s.period_start <= $2 AND s.period_end >= $1)",
            )
            .bind(start)
            .bind(end)
            .fetch_one(pool)
            .await?;
            entries.push(CalendarEntry {
                kind: EntryKind::Payroll,
                date: pay,
                title: format!("Pago de nómina ({unsettled} sin liquidar)"),
                amount: None,
                overdue: false,
                count: 1,
                debt_id: None,
            });
        }
    }

    // Deudas con vencimiento (las vencidas entran siempre; las futuras, hasta `until`).
    let debts: Vec<(i32, String, Option<String>, NaiveDate, i64)> = sqlx::query_as(
        "SELECT o.id, o.creditor_name, o.concept, o.due_on, o.balance
           FROM debt_overview o
          WHERE o.status IN ('pending', 'partially_paid', 'overdue') AND o.balance > 0
            AND o.due_on IS NOT NULL AND o.due_on <= $1
          ORDER BY o.due_on, o.id LIMIT $2",
    )
    .bind(until)
    .bind(MAX_DEBTS + 1)
    .fetch_all(pool)
    .await?;
    let debts_truncated = debts.len() as i64 > MAX_DEBTS;
    let mut to_pay_total = 0i64;
    for (id, creditor, concept, due_on, balance) in debts.into_iter().take(MAX_DEBTS as usize) {
        to_pay_total = to_pay_total.saturating_add(balance);
        entries.push(CalendarEntry {
            kind: EntryKind::Debt,
            date: due_on,
            title: match concept.filter(|c| !c.trim().is_empty()) {
                Some(c) => format!("{creditor}: {c}"),
                None => creditor,
            },
            amount: Some(balance),
            overdue: due_on < today,
            count: 1,
            debt_id: Some(id),
        });
    }

    // Fiados por cobrar: lo vencido en UNA fila; lo que vence en la ventana, una fila por día.
    let fiados: Vec<(NaiveDate, i64, i64)> = sqlx::query_as(
        "SELECT x.due_date, COUNT(*)::BIGINT, COALESCE(SUM(x.balance), 0)::BIGINT FROM (
            SELECT f.due_date, f.total - f.returned - COALESCE(p.paid, 0) AS balance
              FROM fiados f
              LEFT JOIN LATERAL (SELECT SUM(amount) AS paid FROM fiado_payments
                                  WHERE fiado_id = f.id AND status = 'active') p ON TRUE
             WHERE f.status = 'active' AND f.due_date IS NOT NULL AND f.due_date <= $1) x
          WHERE x.balance > 0 GROUP BY x.due_date ORDER BY x.due_date",
    )
    .bind(until)
    .fetch_all(pool)
    .await?;
    let mut to_collect_total = 0i64;
    let (mut late_count, mut late_amount, mut late_first) = (0i64, 0i64, None::<NaiveDate>);
    for (due, count, amount) in fiados {
        to_collect_total = to_collect_total.saturating_add(amount);
        if due < today {
            late_count += count;
            late_amount = late_amount.saturating_add(amount);
            late_first.get_or_insert(due);
        } else {
            entries.push(CalendarEntry {
                kind: EntryKind::Fiado,
                date: due,
                title: format!("Fiados por cobrar ({count})"),
                amount: Some(amount),
                overdue: false,
                count,
                debt_id: None,
            });
        }
    }
    if let Some(first) = late_first {
        entries.push(CalendarEntry {
            kind: EntryKind::Fiado,
            date: first,
            title: format!("Fiados vencidos ({late_count})"),
            amount: Some(late_amount),
            overdue: true,
            count: late_count,
            debt_id: None,
        });
    }

    sort_entries(&mut entries);
    Ok(PaymentsCalendar { today, until, entries, debts_truncated, to_pay_total, to_collect_total })
}

/// Calendario de pagos de los próximos `days` días (1..=90; por defecto 30). Solo lectura.
#[tauri::command]
pub async fn get_payments_calendar(pool: State<'_, DbPool>, days: Option<i64>) -> Result<PaymentsCalendar, String> {
    build(&pool, days.unwrap_or(30)).await.map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(y: i32, m: u32, day: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(y, m, day).unwrap()
    }

    fn entry(kind: EntryKind, date: NaiveDate, overdue: bool, debt_id: Option<i32>) -> CalendarEntry {
        CalendarEntry { kind, date, title: "x".into(), amount: Some(1), overdue, count: 1, debt_id }
    }

    #[test]
    fn el_orden_es_por_fecha_y_el_mismo_dia_primero_lo_vencido() {
        let mut list = vec![
            entry(EntryKind::Fiado, d(2026, 12, 30), false, None),
            entry(EntryKind::Debt, d(2026, 12, 24), false, Some(2)),
            entry(EntryKind::Debt, d(2026, 12, 24), true, Some(1)),
            entry(EntryKind::Payroll, d(2026, 12, 24), false, None),
        ];
        sort_entries(&mut list);
        let order: Vec<(u32, bool, EntryKind)> = list.iter().map(|e| (chrono::Datelike::day(&e.date), e.overdue, e.kind)).collect();
        assert_eq!(
            order,
            vec![
                (24, true, EntryKind::Debt),
                (24, false, EntryKind::Payroll),
                (24, false, EntryKind::Debt),
                (30, false, EntryKind::Fiado)
            ]
        );
    }

    #[test]
    fn las_fechas_de_nomina_siguen_el_ciclo_y_el_dia_de_pago_cuenta() {
        let cfg = calc::CycleConfig { mode: CycleMode::PayDay, kind: calc::PeriodKind::Monthly, days: 15, anchor: None, pay_day: 15 };
        // El período termina EN el día de pago (inclusive): el 15 de diciembre es fecha de pago.
        assert_eq!(payroll_dates(&cfg, d(2026, 12, 15), d(2027, 2, 20)), vec![d(2026, 12, 15), d(2027, 1, 15), d(2027, 2, 15)]);
        assert!(payroll_dates(&cfg, d(2026, 12, 16), d(2027, 1, 14)).is_empty());
    }
}
