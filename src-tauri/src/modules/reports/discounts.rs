//! R10: descuentos y cortesías por vendedor. SOLO LECTURA, del resumen diario por vendedor (096).
//!
//! Descuento = `sales.discount` de ventas completadas sin cortesía (la misma suma de los KPIs).
//! Subtotal = lo que se habría cobrado sin descuento (ventas − IVA + descuento): % descuento = descuento ÷ subtotal.
//! Cortesías = ventas completadas con motivo de cortesía (valor = su subtotal). Su costo sale del
//! resumen general (el costo de las cortesías no se guarda por vendedor).

use chrono::NaiveDate;
use serde::Serialize;
use sqlx::PgPool;
use tauri::State;

use super::dto::DateRange;
use super::summary;
use crate::db::DbPool;
use crate::errors::app_error::AppError;

const MAX_RANGE_DAYS: i64 = 1_830;

#[derive(Debug, Clone, Serialize, PartialEq, Eq, sqlx::FromRow)]
pub struct DiscountAgg {
    pub worker_id: String,
    pub tickets: i64,
    pub sales: i64,
    pub tax: i64,
    pub discount: i64,
    pub courtesy_count: i64,
    pub courtesy_value: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct DiscountRow {
    pub worker_id: String,
    pub worker_name: String,
    pub tickets: i64,
    pub subtotal: i64,
    pub discount: i64,
    pub discount_bps: Option<i64>,
    pub courtesy_count: i64,
    pub courtesy_value: i64,
    /// Más del doble del promedio del equipo (y al menos 1 punto): conviene conversarlo.
    pub high: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct DiscountsReport {
    pub date_from: NaiveDate,
    pub date_to: NaiveDate,
    pub total_discount: i64,
    pub total_subtotal: i64,
    pub discount_bps: Option<i64>,
    pub courtesy_count: i64,
    pub courtesy_value: i64,
    pub courtesy_cost: i64,
    pub rows: Vec<DiscountRow>,
}

fn bps(numerator: i64, denominator: i64) -> Option<i64> {
    (denominator > 0).then(|| ((i128::from(numerator) * 20_000 + i128::from(denominator)) / (i128::from(denominator) * 2)) as i64)
}

/// Del resumen por vendedor.
pub async fn discounts_from_summary(pool: &PgPool, from: NaiveDate, to: NaiveDate) -> Result<Vec<DiscountAgg>, sqlx::Error> {
    sqlx::query_as(
        "SELECT worker_id, SUM(tickets)::BIGINT AS tickets, SUM(sales_total)::BIGINT AS sales, SUM(tax_total)::BIGINT AS tax,
                SUM(discount_total)::BIGINT AS discount, SUM(courtesy_count)::BIGINT AS courtesy_count,
                SUM(courtesy_value)::BIGINT AS courtesy_value
           FROM sales_daily_seller WHERE day BETWEEN $1 AND $2 GROUP BY worker_id
         HAVING SUM(tickets) > 0 OR SUM(courtesy_count) > 0 ORDER BY worker_id",
    )
    .bind(from)
    .bind(to)
    .fetch_all(pool)
    .await
}

/// Lo mismo sobre las ventas (para las pruebas de igualdad).
pub async fn discounts_direct(pool: &PgPool, timezone: &str, from: NaiveDate, to: NaiveDate) -> Result<Vec<DiscountAgg>, sqlx::Error> {
    sqlx::query_as(
        "WITH attributed AS (
             SELECT DISTINCT i.sale_id, x.worker_id FROM imported_workday_sales i
               JOIN workday_sales_imports x ON x.device_id = i.device_id AND x.export_id = i.source_export_id
         )
         SELECT COALESCE(a.worker_id, '') AS worker_id,
                (COUNT(*) FILTER (WHERE s.courtesy_reason IS NULL))::BIGINT AS tickets,
                COALESCE(SUM(s.total) FILTER (WHERE s.courtesy_reason IS NULL), 0)::BIGINT AS sales,
                COALESCE(SUM(s.tax) FILTER (WHERE s.courtesy_reason IS NULL), 0)::BIGINT AS tax,
                COALESCE(SUM(s.discount) FILTER (WHERE s.courtesy_reason IS NULL), 0)::BIGINT AS discount,
                (COUNT(*) FILTER (WHERE s.courtesy_reason IS NOT NULL))::BIGINT AS courtesy_count,
                COALESCE(SUM(s.subtotal) FILTER (WHERE s.courtesy_reason IS NOT NULL), 0)::BIGINT AS courtesy_value
           FROM sales s LEFT JOIN attributed a ON a.sale_id = s.id
          WHERE s.status = 'completed'
            AND s.created_at >= ($1::DATE::TIMESTAMP AT TIME ZONE $3) AND s.created_at < (($2::DATE + 1)::TIMESTAMP AT TIME ZONE $3)
          GROUP BY 1 ORDER BY 1",
    )
    .bind(from)
    .bind(to)
    .bind(timezone)
    .fetch_all(pool)
    .await
}

pub async fn discounts_report(pool: &PgPool, from: NaiveDate, to: NaiveDate) -> Result<DiscountsReport, AppError> {
    if to < from {
        return Err(AppError::Validation("La fecha final no puede ser anterior a la inicial".into()));
    }
    if (to - from).num_days() + 1 > MAX_RANGE_DAYS {
        return Err(AppError::Validation("El rango es demasiado largo para este reporte".into()));
    }
    let timezone: String = sqlx::query_scalar("SELECT timezone FROM app_settings WHERE id = 1").fetch_one(pool).await?;
    summary::refresh(pool, &timezone, Some(&DateRange { from, to })).await?;
    let aggs = discounts_from_summary(pool, from, to).await?;
    let courtesy_cost: i64 = sqlx::query_scalar("SELECT COALESCE(SUM(courtesy_cost), 0)::BIGINT FROM sales_daily_summary WHERE day BETWEEN $1 AND $2")
        .bind(from)
        .bind(to)
        .fetch_one(pool)
        .await?;
    let names: std::collections::HashMap<String, String> =
        sqlx::query_as::<_, (String, String)>("SELECT id, name FROM field_workers").fetch_all(pool).await?.into_iter().collect();

    let subtotal_of = |a: &DiscountAgg| a.sales - a.tax + a.discount;
    let total_discount: i64 = aggs.iter().map(|a| a.discount).sum();
    let total_subtotal: i64 = aggs.iter().map(subtotal_of).sum();
    let team_bps = bps(total_discount, total_subtotal);
    let mut rows: Vec<DiscountRow> = aggs
        .iter()
        .map(|a| {
            let subtotal = subtotal_of(a);
            let discount_bps = bps(a.discount, subtotal);
            DiscountRow {
                worker_id: a.worker_id.clone(),
                worker_name: if a.worker_id.is_empty() { "Sin vendedor (PC)".to_string() } else { names.get(&a.worker_id).cloned().unwrap_or_else(|| a.worker_id.clone()) },
                tickets: a.tickets,
                subtotal,
                discount: a.discount,
                discount_bps,
                courtesy_count: a.courtesy_count,
                courtesy_value: a.courtesy_value,
                // Se compara con el promedio de LOS DEMÁS vendedores (con más de uno en la lista).
                high: aggs.len() > 1 && {
                    let others_discount = total_discount - a.discount;
                    let others_subtotal = total_subtotal - subtotal;
                    match (discount_bps, bps(others_discount, others_subtotal)) {
                        (Some(own), Some(rest)) => own >= 100 && own >= rest * 2 && own > rest,
                        (Some(own), None) => own >= 100,
                        _ => false,
                    }
                },
            }
        })
        .collect();
    rows.sort_by_key(|r| (std::cmp::Reverse(r.discount), r.worker_id.clone()));
    Ok(DiscountsReport {
        date_from: from,
        date_to: to,
        total_discount,
        total_subtotal,
        discount_bps: team_bps,
        courtesy_count: aggs.iter().map(|a| a.courtesy_count).sum(),
        courtesy_value: aggs.iter().map(|a| a.courtesy_value).sum(),
        courtesy_cost,
        rows,
    })
}

#[tauri::command]
pub async fn get_discounts_report(pool: State<'_, DbPool>, date_from: NaiveDate, date_to: NaiveDate) -> Result<DiscountsReport, String> {
    discounts_report(&pool, date_from, date_to).await.map_err(|e| e.to_string())
}
