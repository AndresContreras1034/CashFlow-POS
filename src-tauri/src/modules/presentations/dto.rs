use serde::Deserialize;

#[derive(Debug, Clone, Deserialize)]
pub struct PresentationInput {
    /// `None` crea; con id edita (la variante no se puede cambiar).
    #[serde(default)]
    pub id: Option<i32>,
    pub variant_id: i32,
    pub name: String,
    pub kind: String,
    pub units: i32,
    #[serde(default)]
    pub barcode: Option<String>,
    /// `unidad`, `caja` o `manual`.
    pub price_rule: String,
    /// Presentación de referencia cuando la regla es `caja`.
    #[serde(default)]
    pub reference_id: Option<i32>,
    #[serde(default)]
    pub adjust_bps: i32,
    #[serde(default = "one")]
    pub rounding_step: i64,
    /// Precio escrito cuando la regla es `manual`.
    #[serde(default)]
    pub manual_price: Option<i64>,
    /// «La compro así» (por defecto sí).
    #[serde(default = "yes")]
    pub for_purchase: bool,
    /// «La vendo así» (por defecto sí): sin código se autogenera `PR{id}`.
    #[serde(default = "yes")]
    pub for_sale: bool,
    #[serde(default)]
    pub performed_by: Option<String>,
}

fn one() -> i64 {
    1
}

fn yes() -> bool {
    true
}
