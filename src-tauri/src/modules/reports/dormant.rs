//! R4: capital inmovilizado — mercancía con stock que no sale, por antigüedad. SOLO LECTURA, foto de HOY.
//!
//! Días sin movimiento = hoy − la fecha MÁS RECIENTE entre: última venta de la variante (de todo el
//! historial, leída del resumen diario por variante), última entrada por compra/carga inicial y la
//! fecha de creación de la variante (así lo recién comprado o creado no aparece como «parado»).
//! Valor = stock × costo (misma fórmula que la valorización de inventario). Las cortesías no cuentan
//! como venta.

use chrono::NaiveDate;
use serde::Serialize;
use sqlx::PgPool;
use tauri::State;

use super::summary;
use crate::db::DbPool;
use crate::errors::app_error::AppError;

/// Días desde los que se considera «parado» (escalones: 31-60, 61-90, 91-180, 180+).
pub const MIN_IDLE_DAYS: i32 = 31;
/// Desde cuántos días el valor se cuenta como capital inmovilizado (editable por quien llama).
pub const DEFAULT_DORMANT_FROM: i32 = 61;
const MAX_PRODUCTS: usize = 300;
const LABELS: [&str; 4] = ["31-60 días", "61-90 días", "91-180 días", "Más de 180 días"];

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct DormantBucket {
    pub label: &'static str,
    pub value: i64,
    pub count: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq, sqlx::FromRow)]
pub struct DormantProduct {
    pub variant_id: i32,
    pub product_name: String,
    pub attributes: serde_json::Value,
    pub category_name: String,
    pub stock_milli: i64,
    pub cost: i64,
    /// stock × costo; 0 si el producto no tiene costo (se avisa en `cost_missing`).
    pub value: i64,
    pub cost_missing: bool,
    pub last_sale: Option<NaiveDate>,
    pub last_entry: Option<NaiveDate>,
    pub days_idle: i32,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct DormantCapital {
    pub today: NaiveDate,
    /// Valor a costo de TODO el inventario con stock (denominador del porcentaje).
    pub inventory_value: i64,
    /// Capital inmovilizado: valor de lo que lleva `dormant_from` días o más sin moverse.
    pub dormant_value: i64,
    pub dormant_from: i32,
    pub dormant_share_bps: Option<i64>,
    pub buckets: Vec<DormantBucket>,
    pub products: Vec<DormantProduct>,
    pub truncated: bool,
}

pub fn bucket_index(days_idle: i32) -> Option<usize> {
    match days_idle {
        i32::MIN..=30 => None,
        31..=60 => Some(0),
        61..=90 => Some(1),
        91..=180 => Some(2),
        _ => Some(3),
    }
}

pub async fn dormant_capital(
    pool: &PgPool,
    category_id: Option<i32>,
    min_value: i64,
    dormant_from: i32,
) -> Result<DormantCapital, AppError> {
    let timezone: String = sqlx::query_scalar("SELECT timezone FROM app_settings WHERE id = 1").fetch_one(pool).await?;
    // La última venta sale del resumen por variante: primero se ponen al día los días pendientes.
    summary::refresh(pool, &timezone, None).await?;
    let today: NaiveDate = sqlx::query_scalar("SELECT debt_today()").fetch_one(pool).await?;
    let rows: Vec<DormantProduct> = sqlx::query_as(
        "WITH last_sale AS (
             SELECT variant_id, MAX(day) AS d FROM sales_daily_variant GROUP BY variant_id
         ), last_in AS (
             SELECT variant_id, MAX((created_at AT TIME ZONE $2)::DATE) AS d
               FROM inventory_movements WHERE movement_type IN ('purchase', 'initial_stock') GROUP BY variant_id
         )
         SELECT v.id AS variant_id, p.name AS product_name, v.attributes, c.name AS category_name,
                v.stock_milli::BIGINT AS stock_milli, v.cost,
                ROUND(v.stock_milli::NUMERIC * v.cost::NUMERIC / 1000)::BIGINT AS value,
                (v.cost = 0) AS cost_missing,
                ls.d AS last_sale, li.d AS last_entry,
                ($1::DATE - GREATEST((v.created_at AT TIME ZONE $2)::DATE, ls.d, li.d))::INT AS days_idle
           FROM product_variants v
           JOIN products p ON p.id = v.product_id
           JOIN categories c ON c.id = p.category_id
           LEFT JOIN last_sale ls ON ls.variant_id = v.id
           LEFT JOIN last_in li ON li.variant_id = v.id
          WHERE v.is_active AND p.is_active AND v.stock_milli > 0
            AND ($3::INT IS NULL OR p.category_id = $3)",
    )
    .bind(today)
    .bind(&timezone)
    .bind(category_id)
    .fetch_all(pool)
    .await?;

    let inventory_value: i64 = rows.iter().map(|row| row.value).sum();
    let mut sums = [0i64; 4];
    let mut counts = [0i64; 4];
    let mut dormant_value = 0i64;
    let mut products: Vec<DormantProduct> = Vec::new();
    for row in rows {
        let Some(bucket) = bucket_index(row.days_idle) else { continue };
        sums[bucket] += row.value;
        counts[bucket] += 1;
        if row.days_idle >= dormant_from {
            dormant_value += row.value;
        }
        if row.value >= min_value {
            products.push(row);
        }
    }
    products.sort_by(|a, b| (std::cmp::Reverse(a.value), std::cmp::Reverse(a.days_idle), a.variant_id).cmp(&(std::cmp::Reverse(b.value), std::cmp::Reverse(b.days_idle), b.variant_id)));
    let truncated = products.len() > MAX_PRODUCTS;
    products.truncate(MAX_PRODUCTS);
    Ok(DormantCapital {
        today,
        inventory_value,
        dormant_value,
        dormant_from,
        dormant_share_bps: (inventory_value > 0)
            .then(|| ((i128::from(dormant_value) * 20_000 + i128::from(inventory_value)) / (i128::from(inventory_value) * 2)) as i64),
        buckets: (0..4).map(|i| DormantBucket { label: LABELS[i], value: sums[i], count: counts[i] }).collect(),
        products,
        truncated,
    })
}

/// Capital inmovilizado al día de hoy. Filtros: categoría, valor mínimo y desde cuántos días cuenta como inmovilizado.
#[tauri::command]
pub async fn get_dormant_capital(
    pool: State<'_, DbPool>,
    category_id: Option<i32>,
    min_value: Option<i64>,
    dormant_from: Option<i32>,
) -> Result<DormantCapital, String> {
    dormant_capital(
        &pool,
        category_id,
        min_value.unwrap_or(0).max(0),
        dormant_from.unwrap_or(DEFAULT_DORMANT_FROM).clamp(MIN_IDLE_DAYS, 365),
    )
    .await
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn los_escalones_empiezan_a_los_31_dias() {
        assert_eq!(bucket_index(30), None);
        assert_eq!(bucket_index(-5), None);
        assert_eq!(bucket_index(31), Some(0));
        assert_eq!(bucket_index(60), Some(0));
        assert_eq!(bucket_index(61), Some(1));
        assert_eq!(bucket_index(90), Some(1));
        assert_eq!(bucket_index(91), Some(2));
        assert_eq!(bucket_index(180), Some(2));
        assert_eq!(bucket_index(181), Some(3));
    }
}
