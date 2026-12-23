use chrono::{DateTime, Utc};
use serde::Serialize;
use sqlx::FromRow;

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct Presentation {
    pub id: i32,
    pub variant_id: i32,
    pub name: String,
    pub kind: String,
    pub units: i32,
    pub barcode: Option<String>,
    pub price_rule: String,
    pub reference_id: Option<i32>,
    pub adjust_bps: i32,
    pub rounding_step: i64,
    pub price: i64,
    pub is_active: bool,
    /// Se compra a proveedores en esta presentación (074).
    pub for_purchase: bool,
    /// Se vende así: viaja al celular con su código (074).
    pub for_sale: bool,
    pub created_by: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

/// Resultado de la vista previa: lo mismo que se guardaría.
#[derive(Debug, Clone, Serialize)]
pub struct PresentationPreview {
    pub units: i32,
    pub price: i64,
    /// Precio que tendría vender esas unidades sueltas al precio de la variante.
    pub loose_price: i64,
    /// `loose_price − price` (positivo = la presentación sale más barata).
    pub saving: i64,
    /// Costo de la presentación (costo unitario × unidades).
    pub cost: i64,
    pub margin_bps: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PriceChange {
    pub id: i32,
    pub name: String,
    pub old_price: i64,
    pub new_price: i64,
}

/// Fila corta para listados masivos (una consulta para muchas variantes).
#[derive(Debug, Clone, Serialize, FromRow)]
pub struct PresentationSummary {
    pub variant_id: i32,
    pub id: i32,
    pub name: String,
    pub kind: String,
    pub units: i32,
    pub price: i64,
    pub for_purchase: bool,
    pub for_sale: bool,
}
