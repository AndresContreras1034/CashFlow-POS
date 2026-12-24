//! R2: qué comprar — reposición sugerida por producto, agrupada por proveedor. SOLO LECTURA, foto de HOY.
//!
//! Por variante activa con ventas en la ventana (14/28/56 días):
//! - venta diaria = (unidades vendidas − devoluciones que volvieron al stock) ÷ días de la ventana
//!   (sin cortesías ni ventas anuladas); lo que no se vendió en la ventana no se sugiere (va a R4);
//! - cobertura = stock ÷ venta diaria (stock negativo cuenta como 0);
//! - plazo = mediana de las últimas 5 entregas del proveedor (pedido «pedida» → «recibida»), 7 días si no hay;
//! - colchón = stock mínimo, o 3 días de venta si no tiene mínimo;
//! - sugerido = ⌈venta diaria × (plazo + días objetivo) + colchón − stock − lo que ya viene en camino⌉, mínimo 0;
//! - urgencia: rojo si la cobertura es menor que el plazo, ámbar si es menor que plazo + 7, verde el resto.
//!
//! Todo en milésimas de unidad y enteros (sin decimales flotantes). No cambia ninguna cifra existente.

use std::collections::BTreeMap;

use chrono::NaiveDate;
use serde::Serialize;
use sqlx::PgPool;
use tauri::State;

use crate::db::DbPool;
use crate::errors::app_error::AppError;

pub const DEFAULT_LEAD_DAYS: i64 = 7;
const MAX_ROWS: usize = 1_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Urgency {
    Red,
    Amber,
    Green,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ReorderLine {
    pub variant_id: i32,
    pub product_name: String,
    pub attributes: serde_json::Value,
    pub category_name: String,
    pub stock_milli: i64,
    pub stock_min: i32,
    pub incoming_milli: i64,
    pub sold_milli: i64,
    /// Venta diaria en milésimas de unidad.
    pub daily_milli: i64,
    /// Días que alcanza el stock (décimas de día); `None` si no se vende.
    pub coverage_days_x10: i64,
    pub lead_days: i64,
    pub suggested_qty: i64,
    pub cost: i64,
    /// Cantidad × costo; 0 si no hay costo (ver `cost_missing`).
    pub estimated_cost: i64,
    pub cost_missing: bool,
    pub urgency: Urgency,
    /// La venta de los últimos 7 días difiere más de 50 % de la de la ventana.
    pub trend_changed: bool,
    pub recent_daily_milli: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct SupplierOrder {
    pub supplier_id: Option<i32>,
    pub supplier_name: String,
    pub lead_days: i64,
    pub lines: Vec<ReorderLine>,
    pub estimated_cost: i64,
    pub urgent: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct ReorderReport {
    pub today: NaiveDate,
    pub window_days: i32,
    pub target_days: i32,
    pub products: i64,
    pub estimated_cost: i64,
    /// Productos que se agotan antes de que llegue un pedido hecho hoy.
    pub stockout_before_arrival: i64,
    pub negative_stock: i64,
    pub suppliers: Vec<SupplierOrder>,
    pub truncated: bool,
}

#[derive(sqlx::FromRow)]
struct Row {
    variant_id: i32,
    product_name: String,
    attributes: serde_json::Value,
    category_name: String,
    stock_milli: i64,
    stock_min: i32,
    cost: i64,
    sold_milli: i64,
    recent_milli: i64,
    incoming_milli: i64,
    supplier_id: Option<i32>,
    supplier_name: Option<String>,
}

fn ceil_div(numerator: i128, denominator: i128) -> i128 {
    if numerator <= 0 {
        0
    } else {
        (numerator + denominator - 1) / denominator
    }
}

/// Mediana entera de plazos (días); vacío → plazo por defecto.
pub fn median_lead(mut days: Vec<i64>) -> i64 {
    if days.is_empty() {
        return DEFAULT_LEAD_DAYS;
    }
    days.sort_unstable();
    let mid = days.len() / 2;
    if days.len() % 2 == 1 {
        days[mid]
    } else {
        (days[mid - 1] + days[mid] + 1) / 2
    }
    .max(1)
}

/// Cálculo puro de una variante (probado sin base de datos).
pub fn compute_line(row: &RowInput, window_days: i64, target_days: i64, lead_days: i64) -> Option<ReorderLine> {
    if row.sold_milli <= 0 || window_days <= 0 {
        return None;
    }
    let stock = row.stock_milli.max(0);
    let daily = i128::from(row.sold_milli) / i128::from(window_days);
    if daily <= 0 {
        return None;
    }
    let cushion = if row.stock_min > 0 { i128::from(row.stock_min) * 1000 } else { daily * 3 };
    let need = daily * i128::from(lead_days + target_days) + cushion - i128::from(stock) - i128::from(row.incoming_milli.max(0));
    let suggested = ceil_div(need, 1000) as i64;
    let coverage_x10 = (i128::from(stock) * 10 / daily) as i64;
    let urgency = if coverage_x10 < lead_days * 10 {
        Urgency::Red
    } else if coverage_x10 < (lead_days + 7) * 10 {
        Urgency::Amber
    } else {
        Urgency::Green
    };
    let recent_daily = i128::from(row.recent_milli.max(0)) / 7;
    let trend_changed = (recent_daily - daily).abs() * 2 > daily;
    Some(ReorderLine {
        variant_id: row.variant_id,
        product_name: String::new(),
        attributes: serde_json::Value::Null,
        category_name: String::new(),
        stock_milli: row.stock_milli,
        stock_min: row.stock_min,
        incoming_milli: row.incoming_milli,
        sold_milli: row.sold_milli,
        daily_milli: daily as i64,
        coverage_days_x10: coverage_x10,
        lead_days,
        suggested_qty: suggested,
        cost: row.cost,
        estimated_cost: if row.cost > 0 { suggested * row.cost } else { 0 },
        cost_missing: row.cost == 0,
        urgency,
        trend_changed,
        recent_daily_milli: recent_daily as i64,
    })
}

/// Entradas numéricas de una variante.
pub struct RowInput {
    pub variant_id: i32,
    pub stock_milli: i64,
    pub stock_min: i32,
    pub cost: i64,
    pub sold_milli: i64,
    pub recent_milli: i64,
    pub incoming_milli: i64,
}

pub async fn reorder_report(
    pool: &PgPool,
    window_days: i32,
    target_days: i32,
    supplier_id: Option<i32>,
    category_id: Option<i32>,
) -> Result<ReorderReport, AppError> {
    let window = i64::from(window_days.clamp(7, 120));
    let target = i64::from(target_days.clamp(1, 90));
    let (timezone, today): (String, NaiveDate) = sqlx::query_as(
        "SELECT timezone, (NOW() AT TIME ZONE timezone)::DATE FROM app_settings WHERE id = 1",
    )
    .fetch_one(pool)
    .await?;

    let rows: Vec<Row> = sqlx::query_as(
        "WITH sold AS (
             SELECT si.variant_id,
                    SUM(si.quantity_milli)::BIGINT AS sold,
                    COALESCE(SUM(si.quantity_milli) FILTER (WHERE d.day > $1::DATE - 7), 0)::BIGINT AS recent
               FROM sales s
               CROSS JOIN LATERAL (SELECT (s.created_at AT TIME ZONE $2)::DATE AS day) d
               JOIN sale_items si ON si.sale_id = s.id
              WHERE s.status = 'completed' AND s.courtesy_reason IS NULL
                AND s.created_at >= ($1::DATE - $3::INT)::TIMESTAMP AT TIME ZONE $2 - INTERVAL '1 day'
                AND d.day > $1::DATE - $3::INT AND d.day <= $1::DATE
              GROUP BY si.variant_id
         ), back AS (
             SELECT ri.variant_id,
                    SUM(ri.quantity * 1000)::BIGINT AS qty,
                    COALESCE(SUM(ri.quantity * 1000) FILTER (WHERE (r.created_at AT TIME ZONE $2)::DATE > $1::DATE - 7), 0)::BIGINT AS recent
               FROM sale_returns r
               JOIN sale_return_items ri ON ri.return_id = r.id AND ri.destination = 'restock'
              WHERE r.status = 'confirmed'
                AND (r.created_at AT TIME ZONE $2)::DATE > $1::DATE - $3::INT
                AND (r.created_at AT TIME ZONE $2)::DATE <= $1::DATE
              GROUP BY ri.variant_id
         ), incoming AS (
             SELECT i.variant_id, SUM(GREATEST(i.quantity - COALESCE(i.received_quantity, 0), 0) * 1000)::BIGINT AS qty
               FROM purchase_list_items i JOIN purchase_lists l ON l.id = i.list_id
              WHERE l.status = 'ordered'
              GROUP BY i.variant_id
         )
         SELECT v.id AS variant_id, p.name AS product_name, v.attributes, c.name AS category_name,
                v.stock_milli::BIGINT AS stock_milli, v.stock_min, v.cost,
                (sold.sold - COALESCE(back.qty, 0))::BIGINT AS sold_milli,
                (sold.recent - COALESCE(back.recent, 0))::BIGINT AS recent_milli,
                COALESCE(incoming.qty, 0)::BIGINT AS incoming_milli,
                sup.supplier_id, sup.supplier_name
           FROM sold
           JOIN product_variants v ON v.id = sold.variant_id AND v.is_active
           JOIN products p ON p.id = v.product_id AND p.is_active
           JOIN categories c ON c.id = p.category_id
           LEFT JOIN back ON back.variant_id = v.id
           LEFT JOIN incoming ON incoming.variant_id = v.id
           LEFT JOIN LATERAL (
                SELECT sv.supplier_id, su.name AS supplier_name
                  FROM supplier_variants sv JOIN suppliers su ON su.id = sv.supplier_id
                 WHERE sv.variant_id = v.id
                 ORDER BY sv.is_preferred DESC, sv.last_purchase_at DESC NULLS LAST, sv.id
                 LIMIT 1) sup ON TRUE
          WHERE ($4::INT IS NULL OR sup.supplier_id = $4)
            AND ($5::INT IS NULL OR p.category_id = $5)",
    )
    .bind(today)
    .bind(&timezone)
    .bind(window as i32)
    .bind(supplier_id)
    .bind(category_id)
    .fetch_all(pool)
    .await?;

    // Plazo real de cada proveedor: últimas 5 entregas (pedida → recibida).
    let lead_rows: Vec<(i32, i64)> = sqlx::query_as(
        "SELECT supplier_id, days FROM (
             SELECT x.supplier_id, GREATEST(EXTRACT(EPOCH FROM (l.received_at - l.ordered_at)) / 86400, 0)::BIGINT AS days,
                    ROW_NUMBER() OVER (PARTITION BY x.supplier_id ORDER BY l.received_at DESC) AS rn
               FROM purchase_lists l
               JOIN (SELECT DISTINCT list_id, supplier_id FROM purchase_list_items WHERE supplier_id IS NOT NULL) x ON x.list_id = l.id
              WHERE l.status = 'received' AND l.ordered_at IS NOT NULL AND l.received_at IS NOT NULL
         ) t WHERE rn <= 5",
    )
    .fetch_all(pool)
    .await?;
    let mut leads: BTreeMap<i32, Vec<i64>> = BTreeMap::new();
    for (id, days) in lead_rows {
        leads.entry(id).or_default().push(days);
    }

    let mut negative = 0i64;
    let mut grouped: BTreeMap<(bool, i32), SupplierOrder> = BTreeMap::new();
    let mut truncated = false;
    for row in rows {
        if row.stock_milli < 0 {
            negative += 1;
        }
        let lead = row.supplier_id.and_then(|id| leads.get(&id).cloned()).map_or(DEFAULT_LEAD_DAYS, median_lead);
        let input = RowInput {
            variant_id: row.variant_id,
            stock_milli: row.stock_milli,
            stock_min: row.stock_min,
            cost: row.cost,
            sold_milli: row.sold_milli,
            recent_milli: row.recent_milli,
            incoming_milli: row.incoming_milli,
        };
        let Some(mut line) = compute_line(&input, window, target, lead) else { continue };
        if line.suggested_qty <= 0 {
            continue;
        }
        line.product_name = row.product_name;
        line.attributes = row.attributes;
        line.category_name = row.category_name;
        let key = (row.supplier_id.is_none(), row.supplier_id.unwrap_or(0));
        let order = grouped.entry(key).or_insert_with(|| SupplierOrder {
            supplier_id: row.supplier_id,
            supplier_name: row.supplier_name.clone().unwrap_or_else(|| "Sin proveedor asignado".to_string()),
            lead_days: lead,
            lines: Vec::new(),
            estimated_cost: 0,
            urgent: 0,
        });
        order.estimated_cost += line.estimated_cost;
        order.urgent += i64::from(line.urgency == Urgency::Red);
        order.lines.push(line);
    }
    let mut suppliers: Vec<SupplierOrder> = grouped.into_values().collect();
    let mut kept = 0usize;
    for order in &mut suppliers {
        order.lines.sort_by_key(|l| (l.urgency, std::cmp::Reverse(l.estimated_cost), l.variant_id));
        if kept + order.lines.len() > MAX_ROWS {
            truncated = true;
            order.lines.truncate(MAX_ROWS.saturating_sub(kept));
        }
        kept += order.lines.len();
    }
    suppliers.retain(|o| !o.lines.is_empty());
    suppliers.sort_by_key(|o| (std::cmp::Reverse(o.urgent), o.supplier_id.is_none(), std::cmp::Reverse(o.estimated_cost)));
    let all = suppliers.iter().flat_map(|o| o.lines.iter());
    Ok(ReorderReport {
        today,
        window_days: window as i32,
        target_days: target as i32,
        products: all.clone().count() as i64,
        estimated_cost: all.clone().map(|l| l.estimated_cost).sum(),
        stockout_before_arrival: all.filter(|l| l.urgency == Urgency::Red).count() as i64,
        negative_stock: negative,
        suppliers,
        truncated,
    })
}

#[tauri::command]
pub async fn get_reorder_report(
    pool: State<'_, DbPool>,
    window_days: Option<i32>,
    target_days: Option<i32>,
    supplier_id: Option<i32>,
    category_id: Option<i32>,
) -> Result<ReorderReport, String> {
    reorder_report(&pool, window_days.unwrap_or(28), target_days.unwrap_or(14), supplier_id, category_id)
        .await
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input(stock: i64, sold: i64, min: i32, incoming: i64) -> RowInput {
        RowInput { variant_id: 1, stock_milli: stock, stock_min: min, cost: 500, sold_milli: sold, recent_milli: sold / 4, incoming_milli: incoming }
    }

    #[test]
    fn la_mediana_del_plazo_usa_7_dias_si_no_hay_historial() {
        assert_eq!(median_lead(vec![]), 7);
        assert_eq!(median_lead(vec![9, 3, 5]), 5);
        assert_eq!(median_lead(vec![2, 4]), 3);
        assert_eq!(median_lead(vec![0]), 1);
    }

    #[test]
    fn el_sugerido_cubre_plazo_mas_objetivo_mas_colchon() {
        // 28 unidades en 28 días = 1/día; plazo 7 + objetivo 14 = 21; colchón 3 días = 3; stock 5 → 19.
        let line = compute_line(&input(5_000, 28_000, 0, 0), 28, 14, 7).unwrap();
        assert_eq!((line.daily_milli, line.suggested_qty, line.coverage_days_x10), (1_000, 19, 50));
        assert_eq!(line.urgency, Urgency::Red); // alcanza 5 días < plazo 7
        assert_eq!(line.estimated_cost, 19 * 500);
    }

    #[test]
    fn lo_que_viene_en_camino_y_el_stock_negativo() {
        let line = compute_line(&input(5_000, 28_000, 0, 10_000), 28, 14, 7).unwrap();
        assert_eq!(line.suggested_qty, 9);
        let negative = compute_line(&input(-4_000, 28_000, 2, 0), 28, 14, 7).unwrap();
        assert_eq!((negative.coverage_days_x10, negative.suggested_qty), (0, 23)); // 21 + colchón 2
        assert!(compute_line(&input(0, 0, 0, 0), 28, 14, 7).is_none());
        assert!(compute_line(&input(100_000, 28_000, 0, 0), 28, 14, 7).is_some_and(|l| l.suggested_qty == 0 && l.urgency == Urgency::Green));
    }

    #[test]
    fn la_tendencia_se_marca_si_cambia_mas_de_la_mitad() {
        let mut row = input(5_000, 28_000, 0, 0);
        row.recent_milli = 7_000; // 1/día = igual
        assert!(!compute_line(&row, 28, 14, 7).unwrap().trend_changed);
        row.recent_milli = 14_000; // 2/día
        assert!(compute_line(&row, 28, 14, 7).unwrap().trend_changed);
    }
}
