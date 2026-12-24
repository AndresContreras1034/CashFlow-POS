//! R9: devoluciones por producto, motivo y vendedor — cuánto se devuelve, por qué y cuánto cuesta.
//! SOLO LECTURA, del resumen diario de devoluciones (096) y del resumen de ventas por variante (095).
//!
//! Son las devoluciones CONFIRMADAS hechas en el rango (por fecha de la devolución), de ventas
//! completadas, atribuidas al vendedor de la venta original. «Devoluciones del período sobre ventas del
//! período»: una devolución puede ser de una venta de meses atrás. Lo que se devuelve a merma (`waste`)
//! es plata perdida al costo con el que se vendió; lo que vuelve al stock (`restock`) no se pierde.

use chrono::NaiveDate;
use serde::Serialize;
use sqlx::PgPool;
use tauri::State;

use super::dto::DateRange;
use super::summary;
use crate::db::DbPool;
use crate::errors::app_error::AppError;

const MAX_RANGE_DAYS: i64 = 1_830;
const TOP: i64 = 20;

#[derive(Debug, Clone, Serialize, PartialEq, Eq, sqlx::FromRow)]
pub struct ProductReturns {
    pub variant_id: i32,
    pub product_name: String,
    pub attributes: serde_json::Value,
    pub units: i64,
    pub value: i64,
    pub waste_units: i64,
    /// Unidades vendidas del mismo producto en el mismo período (milésimas).
    pub sold_milli: i64,
    /// Devueltas ÷ vendidas, en bps (`None` si no se vendió nada en el período).
    pub rate_bps: Option<i64>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq, sqlx::FromRow)]
pub struct ReasonReturns {
    pub reason_code: String,
    pub units: i64,
    pub value: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct SellerReturns {
    pub worker_id: String,
    pub worker_name: String,
    pub value: i64,
    pub sales: i64,
    pub rate_bps: Option<i64>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct ReturnsReport {
    pub date_from: NaiveDate,
    pub date_to: NaiveDate,
    pub total_value: i64,
    pub total_tax: i64,
    pub total_units: i64,
    /// Valor de lo que fue a merma (no volvió al stock).
    pub waste_value: i64,
    /// Costo de lo que se perdió por merma (al costo de la venta; lo sin costo no suma).
    pub lost_cost: i64,
    pub waste_units_without_cost: i64,
    pub by_product: Vec<ProductReturns>,
    pub by_reason: Vec<ReasonReturns>,
    pub by_seller: Vec<SellerReturns>,
}

fn bps(numerator: i64, denominator: i64) -> Option<i64> {
    (denominator > 0).then(|| ((i128::from(numerator) * 20_000 + i128::from(denominator)) / (i128::from(denominator) * 2)) as i64)
}

pub async fn returns_report(pool: &PgPool, from: NaiveDate, to: NaiveDate, worker_id: Option<&str>) -> Result<ReturnsReport, AppError> {
    if to < from {
        return Err(AppError::Validation("La fecha final no puede ser anterior a la inicial".into()));
    }
    if (to - from).num_days() + 1 > MAX_RANGE_DAYS {
        return Err(AppError::Validation("El rango es demasiado largo para este reporte".into()));
    }
    let timezone: String = sqlx::query_scalar("SELECT timezone FROM app_settings WHERE id = 1").fetch_one(pool).await?;
    summary::refresh(pool, &timezone, Some(&DateRange { from, to })).await?;

    let (total_value, total_tax, total_units, waste_value): (i64, i64, i64, i64) = sqlx::query_as(
        "SELECT COALESCE(SUM(value), 0)::BIGINT, COALESCE(SUM(tax), 0)::BIGINT, COALESCE(SUM(units), 0)::BIGINT,
                COALESCE(SUM(value) FILTER (WHERE destination = 'waste'), 0)::BIGINT
           FROM sales_daily_returns WHERE day BETWEEN $1 AND $2 AND ($3::TEXT IS NULL OR worker_id = $3)",
    )
    .bind(from)
    .bind(to)
    .bind(worker_id)
    .fetch_one(pool)
    .await?;

    let by_product: Vec<ProductReturns> = sqlx::query_as(
        "WITH r AS (
             SELECT variant_id, SUM(units)::BIGINT AS units, SUM(value)::BIGINT AS value,
                    COALESCE(SUM(units) FILTER (WHERE destination = 'waste'), 0)::BIGINT AS waste_units
               FROM sales_daily_returns WHERE day BETWEEN $1 AND $2 AND ($3::TEXT IS NULL OR worker_id = $3)
              GROUP BY variant_id
         ), sold AS (
             SELECT variant_id, SUM(units_milli)::BIGINT AS sold_milli FROM sales_daily_variant
              WHERE day BETWEEN $1 AND $2 AND variant_id IN (SELECT variant_id FROM r) GROUP BY variant_id
         )
         SELECT r.variant_id, p.name AS product_name, v.attributes, r.units, r.value, r.waste_units,
                COALESCE(sold.sold_milli, 0)::BIGINT AS sold_milli,
                CASE WHEN COALESCE(sold.sold_milli, 0) > 0
                     THEN ROUND((r.units::NUMERIC * 1000 * 10000) / sold.sold_milli)::BIGINT END AS rate_bps
           FROM r JOIN product_variants v ON v.id = r.variant_id JOIN products p ON p.id = v.product_id
           LEFT JOIN sold ON sold.variant_id = r.variant_id
          ORDER BY r.value DESC, r.variant_id
          LIMIT $4",
    )
    .bind(from)
    .bind(to)
    .bind(worker_id)
    .bind(TOP)
    .fetch_all(pool)
    .await?;

    let by_reason: Vec<ReasonReturns> = sqlx::query_as(
        "SELECT reason_code::TEXT, SUM(units)::BIGINT AS units, SUM(value)::BIGINT AS value FROM sales_daily_returns
          WHERE day BETWEEN $1 AND $2 AND ($3::TEXT IS NULL OR worker_id = $3)
          GROUP BY reason_code ORDER BY SUM(value) DESC, reason_code",
    )
    .bind(from)
    .bind(to)
    .bind(worker_id)
    .fetch_all(pool)
    .await?;

    let sellers: Vec<(String, Option<String>, i64, i64)> = sqlx::query_as(
        "SELECT r.worker_id, w.name, r.value, COALESCE(s.sales, 0)::BIGINT FROM (
             SELECT worker_id, SUM(value)::BIGINT AS value FROM sales_daily_returns
              WHERE day BETWEEN $1 AND $2 AND ($3::TEXT IS NULL OR worker_id = $3) GROUP BY worker_id) r
           LEFT JOIN field_workers w ON w.id = r.worker_id
           LEFT JOIN (SELECT worker_id, SUM(sales_total)::BIGINT AS sales FROM sales_daily_seller WHERE day BETWEEN $1 AND $2 GROUP BY worker_id) s
                  ON s.worker_id = r.worker_id
          ORDER BY r.value DESC, r.worker_id",
    )
    .bind(from)
    .bind(to)
    .bind(worker_id)
    .fetch_all(pool)
    .await?;

    // Costo perdido: la merma es poca; se lee directo (el costo está en el renglón de la venta).
    let (lost_cost, without_cost): (i64, i64) = sqlx::query_as(
        "SELECT COALESCE(SUM(ri.quantity * si.unit_cost) FILTER (WHERE si.unit_cost IS NOT NULL), 0)::BIGINT,
                COALESCE(SUM(ri.quantity) FILTER (WHERE si.unit_cost IS NULL), 0)::BIGINT
           FROM sale_returns r
           JOIN sales s ON s.id = r.sale_id AND s.status = 'completed'
           JOIN sale_return_items ri ON ri.return_id = r.id AND ri.destination = 'waste'
           JOIN sale_items si ON si.id = ri.sale_item_id
          WHERE r.status = 'confirmed' AND (r.created_at AT TIME ZONE $3)::DATE BETWEEN $1 AND $2
            AND ($4::TEXT IS NULL OR COALESCE((SELECT MIN(x.worker_id) FROM imported_workday_sales i
                    JOIN workday_sales_imports x ON x.device_id = i.device_id AND x.export_id = i.source_export_id
                   WHERE i.sale_id = r.sale_id), '') = $4)",
    )
    .bind(from)
    .bind(to)
    .bind(&timezone)
    .bind(worker_id)
    .fetch_one(pool)
    .await?;

    Ok(ReturnsReport {
        date_from: from,
        date_to: to,
        total_value,
        total_tax,
        total_units,
        waste_value,
        lost_cost,
        waste_units_without_cost: without_cost,
        by_product,
        by_reason,
        by_seller: sellers
            .into_iter()
            .map(|(id, name, value, sales)| SellerReturns {
                worker_name: if id.is_empty() { "Sin vendedor (PC)".to_string() } else { name.unwrap_or_else(|| id.clone()) },
                worker_id: id,
                value,
                sales,
                rate_bps: bps(value, sales),
            })
            .collect(),
    })
}

#[tauri::command]
pub async fn get_returns_report(
    pool: State<'_, DbPool>,
    date_from: NaiveDate,
    date_to: NaiveDate,
    worker_id: Option<String>,
) -> Result<ReturnsReport, String> {
    returns_report(&pool, date_from, date_to, worker_id.as_deref()).await.map_err(|e| e.to_string())
}
