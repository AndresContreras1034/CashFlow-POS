//! R3: rendimiento por vendedor. SOLO LECTURA, sobre el rango global de fechas.
//!
//! La atribución es la de la nómina (`payroll/service.rs`): una venta es de quien la trajo en su
//! jornada importada (`imported_workday_sales → workday_sales_imports.worker_id`), contada UNA vez
//! (`DISTINCT sale_id, worker_id`). Las ventas hechas en el computador no tienen vendedor y salen
//! en la fila «Sin vendedor (PC)», solo con ventas, tiquetes, descuentos y fiado.
//!
//! Solo cuentan ventas completadas y que no son cortesía. Las devoluciones son las confirmadas que
//! ocurren en el rango, de ventas de ese vendedor (las mismas que descuenta la nómina), y NO cambian
//! las ventas: van en su propia columna. Los días de la semana usan el día del negocio (zona horaria
//! de los ajustes), 1 = lunes … 7 = domingo.

use std::collections::HashMap;

use chrono::NaiveDate;
use serde::Serialize;
use sqlx::PgPool;
use tauri::State;

use super::dto::DateRange;
use super::summary::{self, ATTRIBUTED_CTE};
use crate::db::DbPool;
use crate::errors::app_error::AppError;

/// Id que usa la fila de ventas sin vendedor.
pub const NO_SELLER_ID: &str = "";
/// Rango máximo (días) para no leer años por error.
const MAX_RANGE_DAYS: i64 = 1_100;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct SellerRow {
    /// `""` en la fila «Sin vendedor (PC)».
    pub worker_id: String,
    pub worker_name: String,
    pub sales: i64,
    pub tickets: i64,
    /// Ventas ÷ tiquetes (redondeado), 0 si no hay tiquetes.
    pub average_ticket: i64,
    pub returns: i64,
    /// Ventas − devoluciones.
    pub net_sales: i64,
    pub return_rate_bps: Option<i64>,
    /// Lo que quedó fiado de sus ventas (total − pagos recibidos al vender).
    pub credit: i64,
    pub credit_bps: Option<i64>,
    pub discounts: i64,
    /// Descuento ÷ (ventas + descuento).
    pub discount_bps: Option<i64>,
    pub visits: i64,
    pub visits_invoiced: i64,
    pub effectiveness_bps: Option<i64>,
    /// Suma de (contado − esperado) de sus cierres de caja; negativo = faltó plata.
    pub cash_difference: i64,
    pub cash_shifts: i64,
    pub days_with_sales: i64,
    /// Ventas por día de la semana (lunes … domingo).
    pub sales_by_weekday: [i64; 7],
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct SellerPerformance {
    pub date_from: NaiveDate,
    pub date_to: NaiveDate,
    pub sellers: Vec<SellerRow>,
}

#[derive(Clone, Debug, PartialEq, Eq, sqlx::FromRow)]
pub struct SalesAgg {
    pub worker_id: String,
    pub sales: i64,
    pub tickets: i64,
    pub credit: i64,
    pub discounts: i64,
    pub days: i64,
    pub wd1: i64,
    pub wd2: i64,
    pub wd3: i64,
    pub wd4: i64,
    pub wd5: i64,
    pub wd6: i64,
    pub wd7: i64,
}

impl SalesAgg {
    fn by_weekday(&self) -> [i64; 7] {
        [self.wd1, self.wd2, self.wd3, self.wd4, self.wd5, self.wd6, self.wd7]
    }
}

fn bps(numerator: i64, denominator: i64) -> Option<i64> {
    (denominator > 0).then(|| ((i128::from(numerator) * 20_000 + i128::from(denominator)) / (i128::from(denominator) * 2)) as i64)
}

fn average(sales: i64, tickets: i64) -> i64 {
    if tickets > 0 {
        ((i128::from(sales) * 2 + i128::from(tickets)) / (i128::from(tickets) * 2)) as i64
    } else {
        0
    }
}

/// Cálculo DIRECTO sobre las ventas (la fuente de verdad). Una fila por vendedor y la fila `''`
/// (ventas sin vendedor). Los rangos largos leen del resumen diario, que debe dar lo mismo.
pub async fn sales_direct(pool: &PgPool, timezone: &str, from: NaiveDate, to: NaiveDate, worker_id: Option<&str>) -> Result<Vec<SalesAgg>, sqlx::Error> {
    let sql = format!(
        "WITH cfg AS (SELECT $4::TEXT AS timezone),
         {ATTRIBUTED_CTE},
         sel AS (
             SELECT s.id, s.total, s.discount, lt.t::DATE AS day, EXTRACT(ISODOW FROM lt.t)::INT AS dow
               FROM sales s CROSS JOIN cfg
               CROSS JOIN LATERAL (SELECT s.created_at AT TIME ZONE cfg.timezone AS t) lt
              WHERE s.status = 'completed' AND s.courtesy_reason IS NULL
                AND s.created_at >= ($1::DATE::TIMESTAMP AT TIME ZONE cfg.timezone) - INTERVAL '1 day'
                AND s.created_at <  (($2::DATE + 1)::TIMESTAMP AT TIME ZONE cfg.timezone) + INTERVAL '1 day'
                AND lt.t::DATE BETWEEN $1 AND $2
         ), bounds AS (SELECT MIN(id) AS lo, MAX(id) AS hi FROM sel),
         paid AS (
             SELECT sp.sale_id, SUM(sp.amount)::BIGINT AS paid
               FROM sale_payments sp, bounds
              WHERE sp.sale_id BETWEEN bounds.lo AND bounds.hi
              GROUP BY sp.sale_id
         ), base AS (
             SELECT COALESCE(a.worker_id, '') AS worker_id, sel.total, sel.discount, sel.day, sel.dow,
                    GREATEST(sel.total - COALESCE(paid.paid, 0), 0)::BIGINT AS credit
               FROM sel
               LEFT JOIN attributed a ON a.sale_id = sel.id
               LEFT JOIN paid ON paid.sale_id = sel.id
         )
         SELECT b.worker_id,
                COALESCE(SUM(b.total), 0)::BIGINT AS sales,
                COUNT(*)::BIGINT AS tickets,
                COALESCE(SUM(b.credit), 0)::BIGINT AS credit,
                COALESCE(SUM(b.discount), 0)::BIGINT AS discounts,
                COUNT(DISTINCT b.day)::BIGINT AS days,
                COALESCE(SUM(b.total) FILTER (WHERE b.dow = 1), 0)::BIGINT AS wd1,
                COALESCE(SUM(b.total) FILTER (WHERE b.dow = 2), 0)::BIGINT AS wd2,
                COALESCE(SUM(b.total) FILTER (WHERE b.dow = 3), 0)::BIGINT AS wd3,
                COALESCE(SUM(b.total) FILTER (WHERE b.dow = 4), 0)::BIGINT AS wd4,
                COALESCE(SUM(b.total) FILTER (WHERE b.dow = 5), 0)::BIGINT AS wd5,
                COALESCE(SUM(b.total) FILTER (WHERE b.dow = 6), 0)::BIGINT AS wd6,
                COALESCE(SUM(b.total) FILTER (WHERE b.dow = 7), 0)::BIGINT AS wd7
           FROM base b
          WHERE ($3::TEXT IS NULL OR b.worker_id = $3)
          GROUP BY b.worker_id"
    );
    sqlx::query_as(&sql).bind(from).bind(to).bind(worker_id).bind(timezone).fetch_all(pool).await
}

/// Lo mismo, leído del resumen diario por vendedor (después de recalcular los días sucios del rango).
pub async fn sales_from_summary(pool: &PgPool, timezone: &str, from: NaiveDate, to: NaiveDate, worker_id: Option<&str>) -> Result<Vec<SalesAgg>, sqlx::Error> {
    summary::refresh(pool, timezone, Some(&DateRange { from, to })).await?;
    let sql = "SELECT worker_id,
                COALESCE(SUM(sales_total), 0)::BIGINT AS sales,
                COALESCE(SUM(tickets), 0)::BIGINT AS tickets,
                COALESCE(SUM(credit_total), 0)::BIGINT AS credit,
                COALESCE(SUM(discount_total), 0)::BIGINT AS discounts,
                (COUNT(DISTINCT day) FILTER (WHERE tickets > 0))::BIGINT AS days,
                COALESCE(SUM(sales_total) FILTER (WHERE EXTRACT(ISODOW FROM day) = 1), 0)::BIGINT AS wd1,
                COALESCE(SUM(sales_total) FILTER (WHERE EXTRACT(ISODOW FROM day) = 2), 0)::BIGINT AS wd2,
                COALESCE(SUM(sales_total) FILTER (WHERE EXTRACT(ISODOW FROM day) = 3), 0)::BIGINT AS wd3,
                COALESCE(SUM(sales_total) FILTER (WHERE EXTRACT(ISODOW FROM day) = 4), 0)::BIGINT AS wd4,
                COALESCE(SUM(sales_total) FILTER (WHERE EXTRACT(ISODOW FROM day) = 5), 0)::BIGINT AS wd5,
                COALESCE(SUM(sales_total) FILTER (WHERE EXTRACT(ISODOW FROM day) = 6), 0)::BIGINT AS wd6,
                COALESCE(SUM(sales_total) FILTER (WHERE EXTRACT(ISODOW FROM day) = 7), 0)::BIGINT AS wd7
           FROM sales_daily_seller
          WHERE day BETWEEN $1 AND $2 AND ($3::TEXT IS NULL OR worker_id = $3)
          GROUP BY worker_id
         HAVING SUM(tickets) > 0";
    sqlx::query_as(sql).bind(from).bind(to).bind(worker_id).fetch_all(pool).await
}

/// Devoluciones confirmadas del rango por vendedor de la venta original (`''` = sin vendedor). Directo.
pub async fn returns_direct(pool: &PgPool, timezone: &str, from: NaiveDate, to: NaiveDate, worker_id: Option<&str>) -> Result<Vec<(String, i64)>, sqlx::Error> {
    let sql = format!(
        "WITH cfg AS (SELECT $4::TEXT AS timezone), {ATTRIBUTED_CTE}
         SELECT COALESCE(a.worker_id, ''), COALESCE(SUM(ri.value), 0)::BIGINT
           FROM sale_returns r
           CROSS JOIN cfg
           JOIN sales s ON s.id = r.sale_id AND s.status = 'completed'
           JOIN sale_return_items ri ON ri.return_id = r.id
           LEFT JOIN attributed a ON a.sale_id = r.sale_id
          WHERE r.status = 'confirmed'
            AND (r.created_at AT TIME ZONE cfg.timezone)::DATE BETWEEN $1 AND $2
            AND ($3::TEXT IS NULL OR COALESCE(a.worker_id, '') = $3)
          GROUP BY 1"
    );
    sqlx::query_as(&sql).bind(from).bind(to).bind(worker_id).bind(timezone).fetch_all(pool).await
}

pub async fn returns_from_summary(pool: &PgPool, from: NaiveDate, to: NaiveDate, worker_id: Option<&str>) -> Result<Vec<(String, i64)>, sqlx::Error> {
    sqlx::query_as(
        "SELECT worker_id, COALESCE(SUM(value), 0)::BIGINT FROM sales_daily_returns
          WHERE day BETWEEN $1 AND $2 AND ($3::TEXT IS NULL OR worker_id = $3) GROUP BY worker_id",
    )
    .bind(from)
    .bind(to)
    .bind(worker_id)
    .fetch_all(pool)
    .await
}

pub async fn seller_performance(
    pool: &PgPool,
    date_from: NaiveDate,
    date_to: NaiveDate,
    worker_id: Option<&str>,
) -> Result<SellerPerformance, AppError> {
    if date_to < date_from {
        return Err(AppError::Validation("La fecha final no puede ser anterior a la inicial".into()));
    }
    if (date_to - date_from).num_days() > MAX_RANGE_DAYS {
        return Err(AppError::Validation("El rango es demasiado largo para este reporte".into()));
    }
    let timezone: String = sqlx::query_scalar("SELECT timezone FROM app_settings WHERE id = 1").fetch_one(pool).await?;
    let (sales, returns) = if summary::should_use_summary(&DateRange { from: date_from, to: date_to }) {
        let sales = sales_from_summary(pool, &timezone, date_from, date_to, worker_id).await?;
        (sales, returns_from_summary(pool, date_from, date_to, worker_id).await?)
    } else {
        let sales = sales_direct(pool, &timezone, date_from, date_to, worker_id).await?;
        (sales, returns_direct(pool, &timezone, date_from, date_to, worker_id).await?)
    };

    let visits: Vec<(String, i64, i64)> = sqlx::query_as(
        "SELECT v.worker_id, COUNT(*)::BIGINT, (COUNT(*) FILTER (WHERE v.outcome = 'invoiced'))::BIGINT
           FROM workday_visits v
           CROSS JOIN (SELECT timezone FROM app_settings WHERE id = 1) cfg
          WHERE (v.arrived_at AT TIME ZONE cfg.timezone)::DATE BETWEEN $1 AND $2
            AND ($3::TEXT IS NULL OR v.worker_id = $3)
          GROUP BY v.worker_id",
    )
    .bind(date_from)
    .bind(date_to)
    .bind(worker_id)
    .fetch_all(pool)
    .await?;

    let cash: Vec<(String, i64, i64)> = sqlx::query_as(
        "SELECT worker_id, COALESCE(SUM(difference), 0)::BIGINT, COUNT(*)::BIGINT
           FROM workday_cash
          WHERE workday BETWEEN $1 AND $2 AND ($3::TEXT IS NULL OR worker_id = $3)
          GROUP BY worker_id",
    )
    .bind(date_from)
    .bind(date_to)
    .bind(worker_id)
    .fetch_all(pool)
    .await?;

    let names: HashMap<String, String> = sqlx::query_as::<_, (String, String)>("SELECT id, name FROM field_workers")
        .fetch_all(pool)
        .await?
        .into_iter()
        .collect();

    let mut rows: HashMap<String, SellerRow> = HashMap::new();
    let blank = |id: &str| SellerRow {
        worker_id: id.to_string(),
        worker_name: if id.is_empty() {
            "Sin vendedor (PC)".to_string()
        } else {
            names.get(id).cloned().unwrap_or_else(|| id.to_string())
        },
        sales: 0,
        tickets: 0,
        average_ticket: 0,
        returns: 0,
        net_sales: 0,
        return_rate_bps: None,
        credit: 0,
        credit_bps: None,
        discounts: 0,
        discount_bps: None,
        visits: 0,
        visits_invoiced: 0,
        effectiveness_bps: None,
        cash_difference: 0,
        cash_shifts: 0,
        days_with_sales: 0,
        sales_by_weekday: [0; 7],
    };
    for agg in sales {
        let row = rows.entry(agg.worker_id.clone()).or_insert_with(|| blank(&agg.worker_id));
        row.sales = agg.sales;
        row.tickets = agg.tickets;
        row.credit = agg.credit;
        row.discounts = agg.discounts;
        row.days_with_sales = agg.days;
        row.sales_by_weekday = agg.by_weekday();
    }
    for (id, value) in returns {
        rows.entry(id.clone()).or_insert_with(|| blank(&id)).returns = value;
    }
    for (id, total, invoiced) in visits {
        let row = rows.entry(id.clone()).or_insert_with(|| blank(&id));
        row.visits = total;
        row.visits_invoiced = invoiced;
    }
    for (id, difference, shifts) in cash {
        let row = rows.entry(id.clone()).or_insert_with(|| blank(&id));
        row.cash_difference = difference;
        row.cash_shifts = shifts;
    }
    let mut sellers: Vec<SellerRow> = rows.into_values().collect();
    for row in &mut sellers {
        row.average_ticket = average(row.sales, row.tickets);
        row.net_sales = row.sales - row.returns;
        row.return_rate_bps = bps(row.returns, row.sales);
        row.credit_bps = bps(row.credit, row.sales);
        row.discount_bps = bps(row.discounts, row.sales + row.discounts);
        row.effectiveness_bps = bps(row.visits_invoiced, row.visits);
    }
    // Quien más vende primero; «Sin vendedor» al final de los empates.
    sellers.sort_by_key(|row| (std::cmp::Reverse(row.sales), row.worker_id.is_empty(), row.worker_id.clone()));
    Ok(SellerPerformance { date_from, date_to, sellers })
}

/// Rendimiento por vendedor en el rango. `worker_id` filtra a una persona (`""` = sin vendedor).
#[tauri::command]
pub async fn get_seller_performance(
    pool: State<'_, DbPool>,
    date_from: NaiveDate,
    date_to: NaiveDate,
    worker_id: Option<String>,
) -> Result<SellerPerformance, String> {
    seller_performance(&pool, date_from, date_to, worker_id.as_deref()).await.map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn los_porcentajes_redondean_y_no_dividen_por_cero() {
        assert_eq!(bps(1, 3), Some(3_333));
        assert_eq!(bps(2, 3), Some(6_667));
        assert_eq!(bps(5, 0), None);
        assert_eq!(average(10, 3), 3);
        assert_eq!(average(11, 2), 6);
        assert_eq!(average(10, 0), 0);
    }
}
