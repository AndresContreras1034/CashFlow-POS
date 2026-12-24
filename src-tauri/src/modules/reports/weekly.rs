//! R7: comparativo semana a semana y contra el mismo día del año anterior. SOLO LECTURA, del resumen
//! diario (094) y del resumen por vendedor (096) para lo fiado.
//!
//! - Semana de negocio: lunes a domingo en la zona horaria de los ajustes.
//! - «Hace un año» = fecha − 364 días (así lunes cae con lunes; «− 1 año» desalinea el día de la semana).
//! - La semana en curso se compara con la misma cantidad de días de la anterior (no con la semana completa).
//! - Las cifras son las de la serie de ventas (`gross_sales`, tiquetes, utilidad de la serie), así que
//!   «ventas de la semana» es la misma en todos los reportes.

use chrono::{Datelike, Duration, NaiveDate};
use serde::Serialize;
use sqlx::PgPool;
use tauri::State;

use super::dto::DateRange;
use super::summary;
use crate::db::DbPool;
use crate::errors::app_error::AppError;

pub const WEEKS: i64 = 8;
const YEAR_SHIFT_DAYS: i64 = 364;

#[derive(Debug, Clone, Copy, Default, Serialize, PartialEq, Eq)]
pub struct Metrics {
    pub sales: i64,
    pub tickets: i64,
    pub profit: i64,
    pub credit: i64,
}

impl Metrics {
    fn add(&mut self, other: &Metrics) {
        self.sales += other.sales;
        self.tickets += other.tickets;
        self.profit += other.profit;
        self.credit += other.credit;
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct WeekRow {
    pub week_start: NaiveDate,
    /// Días contados (7, o menos en la semana en curso).
    pub days: i64,
    pub current: Metrics,
    pub year_ago: Metrics,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct DayRow {
    pub weekday: u32,
    pub date: NaiveDate,
    /// `None` si el día aún no llega.
    pub this_week: Option<Metrics>,
    pub last_week: Metrics,
    pub year_ago: Metrics,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct WeeklyComparison {
    pub today: NaiveDate,
    pub weeks: Vec<WeekRow>,
    pub days: Vec<DayRow>,
    /// Variación de ventas de la semana en curso contra la anterior (mismos días), en bps; `None` si antes fue 0.
    pub vs_last_week_bps: Option<i64>,
    pub vs_year_ago_bps: Option<i64>,
    pub previous_week: Metrics,
    pub previous_year: Metrics,
}

/// Variación en bps; `None` si el valor anterior es 0 (nunca «100 %»).
pub fn change_bps(now: i64, before: i64) -> Option<i64> {
    (before != 0).then(|| ((i128::from(now - before) * 20_000 + i128::from(before.abs()) * if now >= before { 1 } else { -1 }) / (i128::from(before.abs()) * 2)) as i64)
}

fn monday_of(date: NaiveDate) -> NaiveDate {
    date - Duration::days(i64::from(date.weekday().num_days_from_monday()))
}

async fn per_day(pool: &PgPool, from: NaiveDate, to: NaiveDate) -> Result<std::collections::HashMap<NaiveDate, Metrics>, sqlx::Error> {
    let rows: Vec<(NaiveDate, i64, i64, i64, i64)> = sqlx::query_as(
        "SELECT d.day, d.gross_sales, d.tickets, (d.profit_base_net_sales - d.cogs_costed_non_courtesy)::BIGINT,
                COALESCE((SELECT SUM(s.credit_total) FROM sales_daily_seller s WHERE s.day = d.day), 0)::BIGINT
           FROM sales_daily_summary d WHERE d.day BETWEEN $1 AND $2 AND d.tickets > 0",
    )
    .bind(from)
    .bind(to)
    .fetch_all(pool)
    .await?;
    Ok(rows.into_iter().map(|(day, sales, tickets, profit, credit)| (day, Metrics { sales, tickets, profit, credit })).collect())
}

fn sum(days: &std::collections::HashMap<NaiveDate, Metrics>, start: NaiveDate, count: i64) -> Metrics {
    let mut total = Metrics::default();
    for offset in 0..count {
        if let Some(m) = days.get(&(start + Duration::days(offset))) {
            total.add(m);
        }
    }
    total
}

pub async fn weekly_comparison(pool: &PgPool, today: Option<NaiveDate>) -> Result<WeeklyComparison, AppError> {
    let timezone: String = sqlx::query_scalar("SELECT timezone FROM app_settings WHERE id = 1").fetch_one(pool).await?;
    let today = match today {
        Some(day) => day,
        None => sqlx::query_scalar("SELECT (NOW() AT TIME ZONE $1)::DATE").bind(&timezone).fetch_one(pool).await?,
    };
    let this_monday = monday_of(today);
    let first_monday = this_monday - Duration::days(7 * (WEEKS - 1));
    let range = DateRange { from: first_monday - Duration::days(YEAR_SHIFT_DAYS), to: today };
    summary::refresh(pool, &timezone, Some(&range)).await?;
    let days = per_day(pool, range.from, range.to).await?;

    let weeks: Vec<WeekRow> = (0..WEEKS)
        .map(|i| {
            let start = first_monday + Duration::days(7 * i);
            let count = if start == this_monday { i64::from(today.weekday().num_days_from_monday()) + 1 } else { 7 };
            WeekRow {
                week_start: start,
                days: count,
                current: sum(&days, start, count),
                year_ago: sum(&days, start - Duration::days(YEAR_SHIFT_DAYS), count),
            }
        })
        .collect();

    let elapsed = i64::from(today.weekday().num_days_from_monday()) + 1;
    let previous_week = sum(&days, this_monday - Duration::days(7), elapsed);
    let previous_year = sum(&days, this_monday - Duration::days(YEAR_SHIFT_DAYS), elapsed);
    let current = weeks[weeks.len() - 1].current;
    let day_rows: Vec<DayRow> = (0..7)
        .map(|i| {
            let date = this_monday + Duration::days(i);
            let metrics = |d: NaiveDate| days.get(&d).copied().unwrap_or_default();
            DayRow {
                weekday: i as u32 + 1,
                date,
                this_week: (date <= today).then(|| metrics(date)),
                last_week: metrics(date - Duration::days(7)),
                year_ago: metrics(date - Duration::days(YEAR_SHIFT_DAYS)),
            }
        })
        .collect();
    Ok(WeeklyComparison {
        today,
        vs_last_week_bps: change_bps(current.sales, previous_week.sales),
        vs_year_ago_bps: change_bps(current.sales, previous_year.sales),
        weeks,
        days: day_rows,
        previous_week,
        previous_year,
    })
}

#[tauri::command]
pub async fn get_weekly_comparison(pool: State<'_, DbPool>) -> Result<WeeklyComparison, String> {
    weekly_comparison(&pool, None).await.map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn la_variacion_no_inventa_100_por_ciento_si_antes_fue_cero() {
        assert_eq!(change_bps(110, 100), Some(1_000));
        assert_eq!(change_bps(92, 100), Some(-800));
        assert_eq!(change_bps(50, 0), None);
        assert_eq!(change_bps(0, 100), Some(-10_000));
    }

    #[test]
    fn el_lunes_de_la_semana_y_el_ano_anterior_caen_en_el_mismo_dia() {
        let wednesday = NaiveDate::from_ymd_opt(2026, 12, 23).unwrap();
        assert_eq!(monday_of(wednesday), NaiveDate::from_ymd_opt(2026, 12, 21).unwrap());
        assert_eq!((monday_of(wednesday) - Duration::days(YEAR_SHIFT_DAYS)).weekday().num_days_from_monday(), 0);
    }
}
