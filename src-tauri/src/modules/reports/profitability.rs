//! R5: rentabilidad por producto (clasificación A/B/C) y deriva del costo. SOLO LECTURA, del resumen
//! diario por variante (095), con el MISMO redondeo que «Más vendidos» (la utilidad se suma sin redondear
//! y se redondea una vez).
//!
//! - Utilidad = ingreso sin IVA − costo, SOLO de renglones con costo; lo que no tiene costo se cuenta aparte.
//! - Margen = utilidad ÷ ingreso con costo.
//! - ABC: productos con utilidad positiva ordenados de mayor a menor; A hasta el 80 % de la utilidad
//!   acumulada, B hasta el 95 %, C el resto. Los de utilidad cero o negativa quedan en «Sin utilidad».
//! - Deriva del costo = costo de hoy − costo promedio al que se vendió en el período (si es mayor que 0,
//!   el precio de venta se quedó atrás).
//! - «Vende mucho y gana poco»: del cuarto superior en unidades y del cuarto inferior en margen.

use chrono::NaiveDate;
use serde::Serialize;
use sqlx::PgPool;
use tauri::State;

use super::dto::DateRange;
use super::summary;
use crate::db::DbPool;
use crate::errors::app_error::AppError;

const MAX_RANGE_DAYS: i64 = 1_830;
const MAX_ROWS: usize = 5_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum AbcClass {
    A,
    B,
    C,
    /// Utilidad cero o negativa, o sin costo para calcularla.
    None,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct ProfitRow {
    pub variant_id: i32,
    pub product_name: String,
    pub attributes: serde_json::Value,
    pub category_name: String,
    pub units_milli: i64,
    pub revenue: i64,
    pub profit: i64,
    pub costed_revenue: i64,
    pub uncosted_units_milli: i64,
    pub margin_bps: Option<i64>,
    pub profit_per_unit: Option<i64>,
    pub share_bps: i64,
    pub class: AbcClass,
    pub avg_sold_cost: Option<i64>,
    pub cost_now: i64,
    /// Costo de hoy − costo promedio vendido (positivo = subió el costo).
    pub cost_drift: Option<i64>,
    pub cost_drift_bps: Option<i64>,
    pub sells_much_earns_little: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct ProfitabilityReport {
    pub date_from: NaiveDate,
    pub date_to: NaiveDate,
    pub total_revenue: i64,
    pub total_profit: i64,
    pub uncosted_units_milli: i64,
    pub class_a: i64,
    pub class_b: i64,
    pub class_c: i64,
    pub rows: Vec<ProfitRow>,
    /// Hasta 5 productos para revisar su precio (el costo subió y se venden mucho).
    pub review_price: Vec<i32>,
    pub truncated: bool,
}

#[derive(sqlx::FromRow)]
struct Raw {
    variant_id: i32,
    product_name: String,
    attributes: serde_json::Value,
    category_name: String,
    units_milli: i64,
    revenue: i64,
    profit: i64,
    costed_revenue: i64,
    uncosted_milli: i64,
    cost_total: i64,
    cost_now: i64,
}

fn bps(numerator: i64, denominator: i64) -> Option<i64> {
    (denominator > 0).then(|| ((i128::from(numerator) * 20_000 + i128::from(denominator)) / (i128::from(denominator) * 2)) as i64)
}

fn percentile(sorted: &[i64], pct: usize) -> i64 {
    if sorted.is_empty() {
        return 0;
    }
    sorted[((sorted.len() - 1) * pct) / 100]
}

pub async fn profitability(pool: &PgPool, from: NaiveDate, to: NaiveDate, category_id: Option<i32>) -> Result<ProfitabilityReport, AppError> {
    if to < from {
        return Err(AppError::Validation("La fecha final no puede ser anterior a la inicial".into()));
    }
    if (to - from).num_days() + 1 > MAX_RANGE_DAYS {
        return Err(AppError::Validation("El rango es demasiado largo para este reporte".into()));
    }
    let timezone: String = sqlx::query_scalar("SELECT timezone FROM app_settings WHERE id = 1").fetch_one(pool).await?;
    summary::refresh(pool, &timezone, Some(&DateRange { from, to })).await?;
    let raws: Vec<Raw> = sqlx::query_as(
        "SELECT t.variant_id, p.name AS product_name, v.attributes, c.name AS category_name,
                t.units_milli, t.revenue, t.profit, t.costed_revenue, t.uncosted_milli, t.cost_total, v.cost AS cost_now
           FROM (SELECT variant_id, SUM(units_milli)::BIGINT AS units_milli, SUM(revenue)::BIGINT AS revenue,
                        ROUND(SUM(profit))::BIGINT AS profit, SUM(costed_revenue)::BIGINT AS costed_revenue,
                        SUM(uncosted_milli)::BIGINT AS uncosted_milli,
                        ROUND(SUM(costed_revenue) - SUM(profit))::BIGINT AS cost_total
                   FROM sales_daily_variant WHERE day BETWEEN $1 AND $2 GROUP BY variant_id) t
           JOIN product_variants v ON v.id = t.variant_id
           JOIN products p ON p.id = v.product_id
           JOIN categories c ON c.id = p.category_id
          WHERE ($3::INT IS NULL OR p.category_id = $3)",
    )
    .bind(from)
    .bind(to)
    .bind(category_id)
    .fetch_all(pool)
    .await?;

    let total_revenue: i64 = raws.iter().map(|r| r.revenue).sum();
    let total_profit: i64 = raws.iter().map(|r| r.profit).sum();
    let positive_total: i64 = raws.iter().map(|r| r.profit.max(0)).sum();
    let uncosted: i64 = raws.iter().map(|r| r.uncosted_milli).sum();

    // ABC por utilidad acumulada.
    let mut order: Vec<usize> = (0..raws.len()).filter(|&i| raws[i].profit > 0).collect();
    order.sort_by_key(|&i| (std::cmp::Reverse(raws[i].profit), raws[i].variant_id));
    let mut class = vec![AbcClass::None; raws.len()];
    let mut running = 0i64;
    for &i in &order {
        let before = running;
        running += raws[i].profit;
        // Una clase se decide por dónde EMPIEZA el producto: el que cruza el 80 % sigue siendo A.
        class[i] = if i128::from(before) * 100 < i128::from(positive_total) * 80 {
            AbcClass::A
        } else if i128::from(before) * 100 < i128::from(positive_total) * 95 {
            AbcClass::B
        } else {
            AbcClass::C
        };
    }

    // Percentiles entre productos con costo y ventas.
    let mut units: Vec<i64> = raws.iter().filter(|r| r.costed_revenue > 0).map(|r| r.units_milli).collect();
    let mut margins: Vec<i64> = raws.iter().filter_map(|r| bps(r.profit, r.costed_revenue)).collect();
    units.sort_unstable();
    margins.sort_unstable();
    let (units_p75, margin_p25) = (percentile(&units, 75), percentile(&margins, 25));

    let mut rows: Vec<ProfitRow> = raws
        .iter()
        .enumerate()
        .map(|(i, r)| {
            let costed_units = r.units_milli - r.uncosted_milli;
            let avg_cost = (costed_units > 0 && r.costed_revenue > 0)
                .then(|| ((i128::from(r.cost_total) * 2000 + i128::from(costed_units)) / (i128::from(costed_units) * 2)) as i64);
            let drift = avg_cost.filter(|_| r.cost_now > 0).map(|cost| r.cost_now - cost);
            let margin = bps(r.profit, r.costed_revenue);
            ProfitRow {
                variant_id: r.variant_id,
                product_name: r.product_name.clone(),
                attributes: r.attributes.clone(),
                category_name: r.category_name.clone(),
                units_milli: r.units_milli,
                revenue: r.revenue,
                profit: r.profit,
                costed_revenue: r.costed_revenue,
                uncosted_units_milli: r.uncosted_milli,
                margin_bps: margin,
                profit_per_unit: (costed_units > 0 && r.costed_revenue > 0)
                    .then(|| ((i128::from(r.profit) * 2000 + i128::from(costed_units)) / (i128::from(costed_units) * 2)) as i64),
                share_bps: if r.profit > 0 { bps(r.profit, positive_total).unwrap_or(0) } else { 0 },
                class: class[i],
                avg_sold_cost: avg_cost,
                cost_now: r.cost_now,
                cost_drift: drift,
                cost_drift_bps: drift.zip(avg_cost).and_then(|(d, c)| bps(d, c)),
                sells_much_earns_little: units.len() >= 4
                    && r.costed_revenue > 0
                    && r.units_milli >= units_p75
                    && margin.is_some_and(|m| m <= margin_p25),
            }
        })
        .collect();
    rows.sort_by_key(|r| (std::cmp::Reverse(r.profit), r.variant_id));

    // Revisar precio: costo subió ≥ 3 %, ordenado por lo que pesa (alza × unidades).
    let mut review: Vec<&ProfitRow> = rows.iter().filter(|r| r.cost_drift_bps.is_some_and(|d| d >= 300)).collect();
    review.sort_by_key(|r| (std::cmp::Reverse(i128::from(r.cost_drift.unwrap_or(0)) * i128::from(r.units_milli)), r.variant_id));
    let review_price: Vec<i32> = review.iter().take(5).map(|r| r.variant_id).collect();

    let count = |c: AbcClass| rows.iter().filter(|r| r.class == c).count() as i64;
    let (class_a, class_b, class_c) = (count(AbcClass::A), count(AbcClass::B), count(AbcClass::C));
    let truncated = rows.len() > MAX_ROWS;
    rows.truncate(MAX_ROWS);
    Ok(ProfitabilityReport {
        date_from: from,
        date_to: to,
        total_revenue,
        total_profit,
        uncosted_units_milli: uncosted,
        class_a,
        class_b,
        class_c,
        rows,
        review_price,
        truncated,
    })
}

#[tauri::command]
pub async fn get_profitability(
    pool: State<'_, DbPool>,
    date_from: NaiveDate,
    date_to: NaiveDate,
    category_id: Option<i32>,
) -> Result<ProfitabilityReport, String> {
    profitability(&pool, date_from, date_to, category_id).await.map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn el_percentil_toma_el_valor_de_esa_posicion() {
        assert_eq!(percentile(&[], 75), 0);
        assert_eq!(percentile(&[1, 2, 3, 4, 5], 25), 2);
        assert_eq!(percentile(&[1, 2, 3, 4, 5], 75), 4);
    }
}
