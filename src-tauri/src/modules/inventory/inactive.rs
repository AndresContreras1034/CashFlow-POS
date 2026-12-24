//! ADM-15 (INV-02): «Inactivos con stock». Un producto o variante desactivado que todavía tiene
//! unidades no cuenta en alertas ni en los paneles de siempre; aquí se ve cuánto capital hay
//! inmovilizado (a costo) y si quedó stock negativo por una venta tardía del celular.

use serde::Serialize;
use sqlx::PgPool;

use crate::errors::app_error::AppError;

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct InactiveStockRow {
    pub variant_id: i32,
    pub product_id: i32,
    pub product_name: String,
    /// Atributos de la variante en texto («caja x24, 1 L»); vacío si no tiene.
    pub variant_label: String,
    pub sku: Option<String>,
    /// Existencias en milésimas (1 unidad = 1000); puede ser negativo.
    pub stock_milli: i64,
    /// Costo por unidad en centavos.
    pub cost: i64,
    /// `stock × costo` en centavos (negativo si el stock es negativo); entero exacto.
    pub value: i64,
    /// `product` (el producto está desactivado) o `variant` (solo la variante).
    pub inactive_level: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct InactiveStockTotals {
    pub variants: i64,
    /// Capital inmovilizado: solo stock positivo, a costo, en centavos.
    pub immobilized_value: i64,
    /// Variantes con stock negativo (vendidas después de desactivarlas): hay que revisar.
    pub negative_variants: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct InactiveStockReport {
    pub rows: Vec<InactiveStockRow>,
    pub totals: InactiveStockTotals,
}

/// Variantes inactivas (por sí mismas o por su producto) con existencias distintas de cero,
/// de mayor a menor capital. El total separa el capital (positivos) de los negativos.
pub async fn list_inactive_stock(pool: &PgPool) -> Result<InactiveStockReport, AppError> {
    let rows: Vec<InactiveStockRow> = sqlx::query_as(
        "SELECT v.id AS variant_id, p.id AS product_id, p.name AS product_name,
                COALESCE((SELECT string_agg(a.value, ', ' ORDER BY a.key)
                            FROM jsonb_each_text(v.attributes) a WHERE a.value <> ''), '') AS variant_label,
                v.sku,
                COALESCE(v.stock_milli, v.stock::BIGINT * 1000) AS stock_milli,
                v.cost::BIGINT AS cost,
                (COALESCE(v.stock_milli, v.stock::BIGINT * 1000) * v.cost::BIGINT / 1000)::BIGINT AS value,
                CASE WHEN p.is_active THEN 'variant' ELSE 'product' END AS inactive_level
           FROM product_variants v
           JOIN products p ON p.id = v.product_id
          WHERE (NOT v.is_active OR NOT p.is_active)
            AND COALESCE(v.stock_milli, v.stock::BIGINT * 1000) <> 0
          ORDER BY value DESC, p.name, v.id",
    )
    .fetch_all(pool)
    .await?;
    let totals = totals_of(&rows);
    Ok(InactiveStockReport { rows, totals })
}

/// Totales (puro): el capital suma solo lo positivo; lo negativo se cuenta aparte.
pub fn totals_of(rows: &[InactiveStockRow]) -> InactiveStockTotals {
    InactiveStockTotals {
        variants: i64::try_from(rows.len()).unwrap_or(i64::MAX),
        immobilized_value: rows.iter().filter(|r| r.stock_milli > 0).map(|r| r.value).sum(),
        negative_variants: i64::try_from(rows.iter().filter(|r| r.stock_milli < 0).count()).unwrap_or(i64::MAX),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(stock_milli: i64, value: i64) -> InactiveStockRow {
        InactiveStockRow {
            variant_id: 1, product_id: 1, product_name: "X".into(), variant_label: String::new(), sku: None,
            stock_milli, cost: 100, value, inactive_level: "product".into(),
        }
    }

    #[test]
    fn el_capital_suma_solo_lo_positivo_y_lo_negativo_se_cuenta_aparte() {
        let totals = totals_of(&[row(3000, 300), row(2500, 250), row(-1000, -100)]);
        assert_eq!(totals, InactiveStockTotals { variants: 3, immobilized_value: 550, negative_variants: 1 });
        assert_eq!(totals_of(&[]), InactiveStockTotals { variants: 0, immobilized_value: 0, negative_variants: 0 });
    }
}
