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

#[derive(Clone, sqlx::FromRow)]
struct SalesAgg {
    worker_id: String,
    sales: i64,
    tickets: i64,
    credit: i64,
    discounts: i64,
    days: i64,
    wd1: i64,
    wd2: i64,
    wd3: i64,
    wd4: i64,
    wd5: i64,
    wd6: i64,
    wd7: i64,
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

/// Condición común: ventas completadas, sin cortesía, del rango en el día del negocio.
const RANGE_WHERE: &str = "s.status = 'completed' AND s.courtesy_reason IS NULL
           AND s.created_at >= ($1::DATE::TIMESTAMP AT TIME ZONE cfg.timezone) - INTERVAL '1 day'
           AND s.created_at <  (($2::DATE + 1)::TIMESTAMP AT TIME ZONE cfg.timezone) + INTERVAL '1 day'
           AND lt.t::DATE BETWEEN $1 AND $2";

/// Ventas de quienes tienen vendedor: se parte de las ventas atribuidas (pocas), no de todas.
fn attributed_sql() -> String {
    format!(
        "WITH attributed AS (
             SELECT DISTINCT i.sale_id, x.worker_id
               FROM imported_workday_sales i
               JOIN workday_sales_imports x ON x.device_id = i.device_id AND x.export_id = i.source_export_id
              WHERE ($3::TEXT IS NULL OR x.worker_id = $3)
         ), base AS (
             SELECT a.worker_id, s.total, s.discount,
                    GREATEST(s.total - COALESCE(p.paid, 0), 0)::BIGINT AS credit,
                    lt.t::DATE AS day,
                    EXTRACT(ISODOW FROM lt.t)::INT AS dow
               FROM attributed a
               JOIN sales s ON s.id = a.sale_id
               CROSS JOIN (SELECT timezone FROM app_settings WHERE id = 1) cfg
               CROSS JOIN LATERAL (SELECT s.created_at AT TIME ZONE cfg.timezone AS t) lt
               LEFT JOIN LATERAL (SELECT SUM(amount)::BIGINT AS paid FROM sale_payments WHERE sale_id = s.id) p ON TRUE
              WHERE {RANGE_WHERE}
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
          GROUP BY b.worker_id"
    )
}

/// Todo el negocio en una sola pasada. «Sin vendedor» = todo − lo atribuido (no se cruza cada venta).
fn everything_sql() -> String {
    format!(
        "WITH base AS (
             SELECT s.total, s.discount,
                    GREATEST(s.total - COALESCE(p.paid, 0), 0)::BIGINT AS credit,
                    EXTRACT(ISODOW FROM lt.t)::INT AS dow
               FROM sales s
               CROSS JOIN (SELECT timezone FROM app_settings WHERE id = 1) cfg
               CROSS JOIN LATERAL (SELECT s.created_at AT TIME ZONE cfg.timezone AS t) lt
               LEFT JOIN LATERAL (SELECT SUM(amount)::BIGINT AS paid FROM sale_payments WHERE sale_id = s.id) p ON TRUE
              WHERE {RANGE_WHERE}
         )
         SELECT '' AS worker_id,
                COALESCE(SUM(b.total), 0)::BIGINT AS sales,
                COUNT(*)::BIGINT AS tickets,
                COALESCE(SUM(b.credit), 0)::BIGINT AS credit,
                COALESCE(SUM(b.discount), 0)::BIGINT AS discounts,
                0::BIGINT AS days,
                COALESCE(SUM(b.total) FILTER (WHERE b.dow = 1), 0)::BIGINT AS wd1,
                COALESCE(SUM(b.total) FILTER (WHERE b.dow = 2), 0)::BIGINT AS wd2,
                COALESCE(SUM(b.total) FILTER (WHERE b.dow = 3), 0)::BIGINT AS wd3,
                COALESCE(SUM(b.total) FILTER (WHERE b.dow = 4), 0)::BIGINT AS wd4,
                COALESCE(SUM(b.total) FILTER (WHERE b.dow = 5), 0)::BIGINT AS wd5,
                COALESCE(SUM(b.total) FILTER (WHERE b.dow = 6), 0)::BIGINT AS wd6,
                COALESCE(SUM(b.total) FILTER (WHERE b.dow = 7), 0)::BIGINT AS wd7
           FROM base b"
    )
}

/// Resta lo atribuido del total del negocio: lo que queda es «Sin vendedor (PC)».
fn unattributed(everything: SalesAgg, named: &[SalesAgg]) -> Option<SalesAgg> {
    let mut rest = everything;
    for agg in named {
        rest.sales -= agg.sales;
        rest.tickets -= agg.tickets;
        rest.credit -= agg.credit;
        rest.discounts -= agg.discounts;
        rest.wd1 -= agg.wd1;
        rest.wd2 -= agg.wd2;
        rest.wd3 -= agg.wd3;
        rest.wd4 -= agg.wd4;
        rest.wd5 -= agg.wd5;
        rest.wd6 -= agg.wd6;
        rest.wd7 -= agg.wd7;
    }
    (rest.tickets > 0).then_some(rest)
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
    let named_filter = worker_id.filter(|id| !id.is_empty());
    let mut sales: Vec<SalesAgg> = sqlx::query_as(&attributed_sql()).bind(date_from).bind(date_to).bind(named_filter).fetch_all(pool).await?;
    if worker_id.is_none() || worker_id == Some(NO_SELLER_ID) {
        // El filtro «sin vendedor» necesita a todos los atribuidos para restarlos.
        let named = if named_filter.is_none() && worker_id.is_some() {
            sqlx::query_as(&attributed_sql()).bind(date_from).bind(date_to).bind(None::<&str>).fetch_all(pool).await?
        } else {
            std::mem::take(&mut sales)
        };
            let everything: SalesAgg = sqlx::query_as(&everything_sql()).bind(date_from).bind(date_to).bind(None::<&str>).fetch_one(pool).await?;
        sales = if worker_id.is_none() { named.clone() } else { Vec::new() };
        if let Some(rest) = unattributed(everything, &named) {
            sales.push(rest);
        }
    }

    let returns: Vec<(String, i64)> = sqlx::query_as(
        "SELECT x.worker_id, COALESCE(SUM(r.total_value), 0)::BIGINT
           FROM sale_returns r
           JOIN sales s ON s.id = r.sale_id AND s.status = 'completed'
           CROSS JOIN (SELECT timezone FROM app_settings WHERE id = 1) cfg
           JOIN (SELECT DISTINCT i.sale_id, x.worker_id FROM imported_workday_sales i
                   JOIN workday_sales_imports x ON x.device_id = i.device_id AND x.export_id = i.source_export_id) x
             ON x.sale_id = r.sale_id
          WHERE r.status = 'confirmed'
            AND (r.created_at AT TIME ZONE cfg.timezone)::DATE BETWEEN $1 AND $2
            AND ($3::TEXT IS NULL OR x.worker_id = $3)
          GROUP BY x.worker_id",
    )
    .bind(date_from)
    .bind(date_to)
    .bind(worker_id)
    .fetch_all(pool)
    .await?;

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
