//! Faltantes: productos con stock negativo (vendidos sin existencias).
//!
//! No hay un día fijo de surtido, así que el negativo se trata como una deuda
//! con los clientes que crece con las ventas. Esta vista muestra cuánto se
//! debe, desde cuándo, si crece, cuánto ya está pedido y cuánto conviene pedir.
//!
//! «Pedido hecho» crea una lista de compras en estado *pedida*: **no toca el
//! stock**. Este solo sube cuando se recibe la mercancía.

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{FromRow, PgPool};

use crate::errors::app_error::AppError;
use crate::modules::audit::{actor::declared_actor, repository as audit_repo};
use crate::modules::suppliers::purchase_lists::{
    list_event, normalize_title, MAX_ITEMS_PER_LIST, MAX_NOTES, MAX_QTY,
};
use crate::modules::suppliers::restock::{
    ASSIGNED_SUPPLIERS_CTE, DEFAULT_COVER_DAYS, DEFAULT_WINDOW_DAYS, MAX_COVER_DAYS,
    MAX_WINDOW_DAYS, MIN_COVER_DAYS, MIN_WINDOW_DAYS,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Trend {
    /// Se vendió más esta semana que la anterior: la deuda sigue creciendo.
    Growing,
    Steady,
    /// Sin ventas esta semana: dejó de crecer.
    Stopped,
}

#[derive(Debug, Clone, Serialize)]
pub struct ShortageItem {
    pub variant_id: i32,
    pub product_name: String,
    pub brand: Option<String>,
    pub attributes: serde_json::Value,
    pub sku: Option<String>,
    pub barcode: Option<String>,
    pub category_name: String,
    pub stock: i32,
    /// Unidades que se deben (stock en positivo).
    pub owed: i64,
    /// Desde cuándo está en negativo sin interrupción.
    pub negative_since: Option<DateTime<Utc>>,
    pub sold_7d: i64,
    pub sold_prev_7d: i64,
    pub sold_window: i64,
    pub trend: Trend,
    /// Unidades ya pedidas que aún no llegaron.
    pub on_order: i64,
    pub order_list_ids: Vec<i32>,
    /// Lo que conviene pedir ahora (deuda + cobertura − lo ya pedido).
    pub recommended: i64,
    pub unit_cost: Option<i64>,
    pub supplier_id: Option<i32>,
    pub supplier_name: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ShortageSummary {
    pub products: i64,
    pub owed_units: i64,
    pub growing: i64,
    pub on_order_units: i64,
    pub to_order_units: i64,
    pub estimated_cost: i64,
    pub items_without_cost: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct ShortageOverview {
    pub summary: ShortageSummary,
    pub items: Vec<ShortageItem>,
}

#[derive(Debug, FromRow)]
struct Row {
    variant_id: i32,
    product_name: String,
    brand: Option<String>,
    attributes: serde_json::Value,
    sku: Option<String>,
    barcode: Option<String>,
    category_name: String,
    stock: i32,
    variant_cost: i64,
    negative_since: Option<DateTime<Utc>>,
    sold_7d: i64,
    sold_prev_7d: i64,
    sold_window: i64,
    on_order: i64,
    order_list_ids: Vec<i32>,
    supplier_id: Option<i32>,
    supplier_name: Option<String>,
}

// ============================================================
// FUNCIONES PURAS
// ============================================================

pub fn trend(sold_7d: i64, sold_prev_7d: i64) -> Trend {
    if sold_7d <= 0 {
        Trend::Stopped
    } else if sold_7d > sold_prev_7d {
        Trend::Growing
    } else {
        Trend::Steady
    }
}

/// Lo que conviene pedir: la deuda, más lo que se venderá mientras llega y se
/// cubre el siguiente período, menos lo que ya está pedido. Nunca negativo.
pub fn recommended_qty(
    owed: i64,
    on_order: i64,
    sold_window: i64,
    window_days: i32,
    cover_days: i32,
) -> i64 {
    let window = i64::from(window_days).max(1);
    let product = sold_window.max(0).saturating_mul(i64::from(cover_days).max(0));
    let demand = product.saturating_add(window - 1) / window;
    owed.max(0)
        .saturating_add(demand)
        .saturating_sub(on_order.max(0))
        .max(0)
}

fn check_params(window_days: Option<i32>, cover_days: Option<i32>) -> Result<(i32, i32), AppError> {
    let window = window_days.unwrap_or(DEFAULT_WINDOW_DAYS);
    let cover = cover_days.unwrap_or(DEFAULT_COVER_DAYS);
    if !(MIN_WINDOW_DAYS..=MAX_WINDOW_DAYS).contains(&window) {
        return Err(AppError::validation(&format!(
            "La ventana de ventas debe estar entre {MIN_WINDOW_DAYS} y {MAX_WINDOW_DAYS} días"
        )));
    }
    if !(MIN_COVER_DAYS..=MAX_COVER_DAYS).contains(&cover) {
        return Err(AppError::validation(&format!(
            "Los días de cobertura deben estar entre {MIN_COVER_DAYS} y {MAX_COVER_DAYS} días"
        )));
    }
    Ok((window, cover))
}

// ============================================================
// CONSULTA
// ============================================================

pub async fn get_shortages(
    pool: &PgPool,
    window_days: Option<i32>,
    cover_days: Option<i32>,
) -> Result<ShortageOverview, AppError> {
    let (window, cover) = check_params(window_days, cover_days)?;

    let rows = sqlx::query_as::<_, Row>(&format!(
        "WITH {ASSIGNED_SUPPLIERS_CTE},
         sold AS (
             SELECT m.variant_id,
                    COALESCE(SUM(m.quantity) FILTER (WHERE m.created_at >= NOW() - INTERVAL '7 days'), 0)::BIGINT AS s7,
                    COALESCE(SUM(m.quantity) FILTER (WHERE m.created_at >= NOW() - INTERVAL '14 days'
                                                       AND m.created_at <  NOW() - INTERVAL '7 days'), 0)::BIGINT AS p7,
                    COALESCE(SUM(m.quantity) FILTER (WHERE m.created_at >= NOW() - make_interval(days => $1)), 0)::BIGINT AS sw
             FROM inventory_movements m
             WHERE m.movement_type = 'sale'
               AND m.created_at >= NOW() - make_interval(days => GREATEST($1, 14))
             GROUP BY m.variant_id
         ),
         ordered AS (
             SELECT i.variant_id,
                    SUM(GREATEST(i.quantity - COALESCE(i.received_quantity, 0), 0))::BIGINT AS qty,
                    ARRAY_AGG(DISTINCT i.list_id ORDER BY i.list_id) AS lists
             FROM purchase_list_items i
             JOIN purchase_lists l ON l.id = i.list_id
             WHERE l.status = 'ordered'
             GROUP BY i.variant_id
         )
         SELECT v.id AS variant_id, p.name AS product_name, p.brand, v.attributes,
                v.sku, v.barcode, c.name AS category_name, v.stock, v.cost AS variant_cost,
                (SELECT MIN(m.created_at) FROM inventory_movements m
                  WHERE m.variant_id = v.id
                    AND m.created_at > COALESCE(
                        (SELECT MAX(z.created_at) FROM inventory_movements z
                          WHERE z.variant_id = v.id AND z.stock_after >= 0),
                        '-infinity'::TIMESTAMPTZ)) AS negative_since,
                COALESCE(s.s7, 0) AS sold_7d, COALESCE(s.p7, 0) AS sold_prev_7d,
                COALESCE(s.sw, 0) AS sold_window,
                COALESCE(o.qty, 0) AS on_order, COALESCE(o.lists, ARRAY[]::INT[]) AS order_list_ids,
                a.supplier_id, sup.name AS supplier_name
         FROM product_variants v
         JOIN products p ON p.id = v.product_id
         JOIN categories c ON c.id = p.category_id
         LEFT JOIN sold s ON s.variant_id = v.id
         LEFT JOIN ordered o ON o.variant_id = v.id
         LEFT JOIN assigned_suppliers a ON a.variant_id = v.id
         LEFT JOIN suppliers sup ON sup.id = a.supplier_id
         WHERE v.stock < 0 AND v.is_active AND p.is_active
         ORDER BY v.stock ASC, p.name ASC"
    ))
    .bind(window)
    .fetch_all(pool)
    .await
    .map_err(AppError::from)?;

    let mut items: Vec<ShortageItem> = rows
        .into_iter()
        .map(|r| {
            let owed = -i64::from(r.stock);
            ShortageItem {
                variant_id: r.variant_id,
                product_name: r.product_name,
                brand: r.brand,
                attributes: r.attributes,
                sku: r.sku,
                barcode: r.barcode,
                category_name: r.category_name,
                stock: r.stock,
                owed,
                negative_since: r.negative_since,
                sold_7d: r.sold_7d,
                sold_prev_7d: r.sold_prev_7d,
                sold_window: r.sold_window,
                trend: trend(r.sold_7d, r.sold_prev_7d),
                on_order: r.on_order,
                order_list_ids: r.order_list_ids,
                recommended: recommended_qty(owed, r.on_order, r.sold_window, window, cover),
                unit_cost: (r.variant_cost > 0).then_some(r.variant_cost),
                supplier_id: r.supplier_id,
                supplier_name: r.supplier_name,
            }
        })
        .collect();
    // Primero lo que más se debe.
    items.sort_by(|a, b| b.owed.cmp(&a.owed).then_with(|| a.product_name.cmp(&b.product_name)));

    let summary = ShortageSummary {
        products: items.len() as i64,
        owed_units: items.iter().map(|i| i.owed).sum(),
        growing: items.iter().filter(|i| i.trend == Trend::Growing).count() as i64,
        on_order_units: items.iter().map(|i| i.on_order).sum(),
        to_order_units: items.iter().map(|i| i.recommended).sum(),
        estimated_cost: items
            .iter()
            .filter_map(|i| i.unit_cost.map(|c| c.saturating_mul(i.recommended)))
            .fold(0i64, i64::saturating_add),
        items_without_cost: items
            .iter()
            .filter(|i| i.unit_cost.is_none() && i.recommended > 0)
            .count() as i64,
    };
    Ok(ShortageOverview { summary, items })
}

// ============================================================
// «PEDIDO HECHO»
// ============================================================

#[derive(Debug, Clone, Deserialize)]
pub struct OrderLineDto {
    pub variant_id: i32,
    pub quantity: i32,
}

#[derive(Debug, Clone, Deserialize)]
pub struct RegisterOrderDto {
    pub title: Option<String>,
    pub notes: Option<String>,
    pub items: Vec<OrderLineDto>,
    pub created_by: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct RegisteredOrder {
    pub list_id: i32,
    pub items: usize,
}

/// Registra que el pedido ya se hizo. Crea una lista *pedida*; **no cambia el
/// stock**: sube cuando se recibe la mercancía.
pub async fn register_order(pool: &PgPool, dto: RegisterOrderDto) -> Result<RegisteredOrder, AppError> {
    if dto.items.is_empty() {
        return Err(AppError::validation("Elige al menos un producto para el pedido"));
    }
    if dto.items.len() as i64 > MAX_ITEMS_PER_LIST {
        return Err(AppError::validation(&format!(
            "Un pedido admite hasta {MAX_ITEMS_PER_LIST} productos"
        )));
    }
    let mut ids = Vec::with_capacity(dto.items.len());
    let mut quantities = Vec::with_capacity(dto.items.len());
    for line in &dto.items {
        if !(1..=MAX_QTY).contains(&line.quantity) {
            return Err(AppError::validation(&format!(
                "La cantidad debe estar entre 1 y {MAX_QTY}"
            )));
        }
        if ids.contains(&line.variant_id) {
            return Err(AppError::validation("Un producto no puede repetirse en el pedido"));
        }
        ids.push(line.variant_id);
        quantities.push(line.quantity);
    }
    let title = match dto.title.as_deref().map(str::trim).filter(|t| !t.is_empty()) {
        Some(t) => normalize_title(t)?,
        None => format!("Pedido de faltantes {}", chrono::Local::now().format("%Y-%m-%d")),
    };
    let notes = dto.notes.map(|n| n.trim().to_string()).filter(|n| !n.is_empty());
    if notes.as_deref().is_some_and(|n| n.chars().count() > MAX_NOTES) {
        return Err(AppError::validation("Las notas son demasiado largas"));
    }
    let actor = declared_actor(&dto.created_by);
    let created_by = actor.clone().unwrap_or_else(|| "system".to_string());

    let mut tx = pool.begin().await.map_err(AppError::from)?;
    let known: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM product_variants WHERE id = ANY($1)")
        .bind(&ids[..])
        .fetch_one(&mut *tx)
        .await
        .map_err(AppError::from)?;
    if known != ids.len() as i64 {
        return Err(AppError::validation("Alguno de los productos ya no existe"));
    }
    let list_id: i32 = sqlx::query_scalar(
        "INSERT INTO purchase_lists (title, notes, status, created_by, ordered_at)
         VALUES ($1, $2, 'ordered', $3, NOW()) RETURNING id",
    )
    .bind(&title)
    .bind(&notes)
    .bind(&created_by)
    .fetch_one(&mut *tx)
    .await
    .map_err(AppError::from)?;

    sqlx::query(&format!(
        "WITH {ASSIGNED_SUPPLIERS_CTE}
         INSERT INTO purchase_list_items
             (list_id, variant_id, supplier_id, quantity, source, suggested_qty, created_by)
         SELECT $1, x.variant_id, a.supplier_id, x.quantity, 'recommended', x.quantity, $4
         FROM UNNEST($2::INT[], $3::INT[]) AS x(variant_id, quantity)
         LEFT JOIN assigned_suppliers a ON a.variant_id = x.variant_id"
    ))
    .bind(list_id)
    .bind(&ids[..])
    .bind(&quantities[..])
    .bind(&created_by)
    .execute(&mut *tx)
    .await
    .map_err(AppError::from)?;

    audit_repo::insert_event(
        &mut tx,
        list_event(
            actor,
            "purchase_list_ordered_from_shortages",
            list_id,
            format!("Pedido #{list_id} hecho por faltantes: {} productos (el stock no cambia hasta recibirlo)", ids.len()),
            None,
            json!({ "items": ids.len(), "variant_ids": ids.iter().take(100).collect::<Vec<_>>() }),
        ),
    )
    .await
    .map_err(AppError::from)?;
    tx.commit().await.map_err(AppError::from)?;
    Ok(RegisteredOrder { list_id, items: ids.len() })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recomienda_deuda_mas_cobertura_menos_lo_pedido() {
        // Debe 10; vende 30 en 30 días; cubrir 14 días => 14 más: 24.
        assert_eq!(recommended_qty(10, 0, 30, 30, 14), 24);
        // Ya pidió 24: no hace falta más.
        assert_eq!(recommended_qty(10, 24, 30, 30, 14), 0);
        // Pidió de más: nunca negativo.
        assert_eq!(recommended_qty(10, 100, 30, 30, 14), 0);
        // Sin ventas recientes, solo la deuda.
        assert_eq!(recommended_qty(7, 0, 0, 30, 14), 7);
        // Redondea hacia arriba la demanda.
        assert_eq!(recommended_qty(0, 0, 1, 30, 14), 1);
    }

    #[test]
    fn tendencia_de_la_deuda() {
        assert_eq!(trend(0, 5), Trend::Stopped);
        assert_eq!(trend(6, 5), Trend::Growing);
        assert_eq!(trend(5, 5), Trend::Steady);
        assert_eq!(trend(3, 5), Trend::Steady);
    }

    #[test]
    fn rechaza_parametros_fuera_de_rango() {
        assert!(check_params(Some(3), None).is_err());
        assert!(check_params(None, Some(0)).is_err());
        assert_eq!(check_params(None, None).unwrap(), (30, 14));
    }
}
