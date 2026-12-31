use chrono::NaiveDate;
pub use crate::types::pagination::{PaginatedResponse, SortDir};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value as JsonValue;

use crate::modules::inventory::models::{MovementReason, StockStatus};
use crate::types::quantity::QTY_SCALE;

// ============================================================
// CATEGORÍAS
// ============================================================

#[derive(Debug, Deserialize)]
pub struct CreateCategoryDto {
    pub name: String,
    pub description: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateCategoryDto {
    pub name: Option<String>,
    pub description: Option<String>,
    pub is_active: Option<bool>,
}

// ============================================================
// PRODUCTOS
// ============================================================

#[derive(Debug, Default)]
pub enum NullableField<T> {
    #[default]
    Absent,
    Null,
    Value(T),
}

impl<'de, T: Deserialize<'de>> Deserialize<'de> for NullableField<T> {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        Ok(match Option::<T>::deserialize(deserializer)? {
            Some(value) => Self::Value(value),
            None => Self::Null,
        })
    }
}

impl<T> NullableField<T> {
    pub fn into_update_value(self) -> (bool, Option<T>) {
        match self {
            Self::Absent => (false, None),
            Self::Null => (true, None),
            Self::Value(value) => (true, Some(value)),
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct CreateProductDto {
    pub category_id: i32,
    pub name: String,
    pub description: Option<String>,
    pub brand: Option<String>,
    pub image_url: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateProductDto {
    pub category_id: Option<i32>,
    pub name: Option<String>,
    #[serde(default)]
    pub description: NullableField<String>,
    #[serde(default)]
    pub brand: NullableField<String>,
    #[serde(default)]
    pub image_url: NullableField<String>,
    pub is_active: Option<bool>,
}

// ============================================================
// VARIANTES
// ============================================================

#[derive(Debug, Deserialize)]
pub struct CreateVariantDto {
    pub product_id: i32,
    pub attributes: JsonValue,
    pub sku: Option<String>,
    pub barcode: Option<String>,
    pub price: i64,
    pub cost: Option<i64>,
    pub stock: Option<i32>,
    pub stock_min: Option<i32>,
    pub allow_negative: Option<bool>,
    /// Casilla «Caja»: la variante admite fracciones. Ausente = no.
    #[serde(default)]
    pub fractional: Option<bool>,
    /// Stock inicial en milésimas (1 unidad = 1000). Si viene, manda sobre `stock`.
    #[serde(default)]
    pub stock_milli: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateVariantDto {
    pub attributes: Option<JsonValue>,
    #[serde(default)]
    pub sku: NullableField<String>,
    #[serde(default)]
    pub barcode: NullableField<String>,
    pub price: Option<i64>,
    pub cost: Option<i64>,
    pub stock_min: Option<i32>,
    pub allow_negative: Option<bool>,
    pub is_active: Option<bool>,
    /// Casilla «Caja». Ausente = no cambia.
    #[serde(default)]
    pub fractional: Option<bool>,
}

// ============================================================
// MOVIMIENTOS DE INVENTARIO
// ============================================================

#[derive(Debug, Deserialize)]
pub struct StockEntryDto {
    pub variant_id: i32,
    pub quantity: i32,
    pub unit_cost: Option<i64>,
    pub notes: Option<String>,
    pub created_by: Option<String>,
    /// Clave que identifica esta operación del usuario. Si llega repetida
    /// (doble clic, reintento), no se vuelve a aplicar.
    #[serde(default)]
    pub idempotency_key: Option<uuid::Uuid>,
}

#[derive(Debug, Deserialize)]
pub struct StockOutDto {
    pub variant_id: i32,
    pub quantity: i32,
    #[serde(default)]
    pub unit_cost: Option<i64>,
    pub reason: Option<MovementReason>,
    pub notes: Option<String>,
    pub created_by: Option<String>,
    pub sale_id: Option<i32>,
    /// Ver `StockEntryDto::idempotency_key`.
    #[serde(default)]
    pub idempotency_key: Option<uuid::Uuid>,
}

#[derive(Debug, Deserialize)]
pub struct StockAdjustmentDto {
    pub variant_id: i32,
    pub actual_stock: i32,
    pub reason: Option<MovementReason>,
    pub notes: Option<String>,
    pub created_by: Option<String>,
}

// ------------------------------------------------------------
// Versión en milésimas (1 unidad = 1000). Es la que usa el núcleo de stock; los DTO
// enteros de arriba se convierten con `From` (cantidad × 1000) y siguen igual para
// quien ya los usa.
// ------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct StockEntryMilliDto {
    pub variant_id: i32,
    pub quantity_milli: i64,
    pub unit_cost: Option<i64>,
    pub notes: Option<String>,
    pub created_by: Option<String>,
    pub idempotency_key: Option<uuid::Uuid>,
}

#[derive(Debug, Clone)]
pub struct StockOutMilliDto {
    pub variant_id: i32,
    pub quantity_milli: i64,
    pub unit_cost: Option<i64>,
    pub reason: Option<MovementReason>,
    pub notes: Option<String>,
    pub created_by: Option<String>,
    pub sale_id: Option<i32>,
    pub idempotency_key: Option<uuid::Uuid>,
}

#[derive(Debug, Clone)]
pub struct StockAdjustmentMilliDto {
    pub variant_id: i32,
    pub actual_stock_milli: i64,
    pub reason: Option<MovementReason>,
    pub notes: Option<String>,
    pub created_by: Option<String>,
}

impl From<StockEntryDto> for StockEntryMilliDto {
    fn from(dto: StockEntryDto) -> Self {
        Self {
            variant_id: dto.variant_id,
            quantity_milli: i64::from(dto.quantity) * QTY_SCALE,
            unit_cost: dto.unit_cost,
            notes: dto.notes,
            created_by: dto.created_by,
            idempotency_key: dto.idempotency_key,
        }
    }
}

impl From<StockOutDto> for StockOutMilliDto {
    fn from(dto: StockOutDto) -> Self {
        Self {
            variant_id: dto.variant_id,
            quantity_milli: i64::from(dto.quantity) * QTY_SCALE,
            unit_cost: dto.unit_cost,
            reason: dto.reason,
            notes: dto.notes,
            created_by: dto.created_by,
            sale_id: dto.sale_id,
            idempotency_key: dto.idempotency_key,
        }
    }
}

impl From<StockAdjustmentDto> for StockAdjustmentMilliDto {
    fn from(dto: StockAdjustmentDto) -> Self {
        Self {
            variant_id: dto.variant_id,
            actual_stock_milli: i64::from(dto.actual_stock) * QTY_SCALE,
            reason: dto.reason,
            notes: dto.notes,
            created_by: dto.created_by,
        }
    }
}

/// Cantidad que llega de la interfaz: `quantity_milli` manda; si falta, `quantity` × 1000.
pub fn resolve_milli(quantity: Option<i32>, quantity_milli: Option<i64>) -> Result<i64, &'static str> {
    match (quantity_milli, quantity) {
        (Some(milli), _) => Ok(milli),
        (None, Some(units)) => Ok(i64::from(units) * QTY_SCALE),
        (None, None) => Err("Indica la cantidad"),
    }
}

/// Lo que envía la interfaz en una entrada de stock (entero o en milésimas).
#[derive(Debug, Deserialize)]
pub struct StockEntryInput {
    pub variant_id: i32,
    #[serde(default)]
    pub quantity: Option<i32>,
    #[serde(default)]
    pub quantity_milli: Option<i64>,
    pub unit_cost: Option<i64>,
    pub notes: Option<String>,
    pub created_by: Option<String>,
    #[serde(default)]
    pub idempotency_key: Option<uuid::Uuid>,
}

impl StockEntryInput {
    pub fn into_milli(self) -> Result<StockEntryMilliDto, &'static str> {
        Ok(StockEntryMilliDto {
            variant_id: self.variant_id,
            quantity_milli: resolve_milli(self.quantity, self.quantity_milli)?,
            unit_cost: self.unit_cost,
            notes: self.notes,
            created_by: self.created_by,
            idempotency_key: self.idempotency_key,
        })
    }
}

/// Lo que envía la interfaz en una salida manual (entero o en milésimas).
#[derive(Debug, Deserialize)]
pub struct StockOutInput {
    pub variant_id: i32,
    #[serde(default)]
    pub quantity: Option<i32>,
    #[serde(default)]
    pub quantity_milli: Option<i64>,
    #[serde(default)]
    pub unit_cost: Option<i64>,
    pub reason: Option<MovementReason>,
    pub notes: Option<String>,
    pub created_by: Option<String>,
    pub sale_id: Option<i32>,
    #[serde(default)]
    pub idempotency_key: Option<uuid::Uuid>,
}

impl StockOutInput {
    pub fn into_milli(self) -> Result<StockOutMilliDto, &'static str> {
        Ok(StockOutMilliDto {
            variant_id: self.variant_id,
            quantity_milli: resolve_milli(self.quantity, self.quantity_milli)?,
            unit_cost: self.unit_cost,
            reason: self.reason,
            notes: self.notes,
            created_by: self.created_by,
            sale_id: self.sale_id,
            idempotency_key: self.idempotency_key,
        })
    }
}

/// Lo que envía la interfaz en un ajuste de stock (entero o en milésimas).
#[derive(Debug, Deserialize)]
pub struct StockAdjustmentInput {
    pub variant_id: i32,
    #[serde(default)]
    pub actual_stock: Option<i32>,
    #[serde(default)]
    pub actual_stock_milli: Option<i64>,
    pub reason: Option<MovementReason>,
    pub notes: Option<String>,
    pub created_by: Option<String>,
}

impl StockAdjustmentInput {
    pub fn into_milli(self) -> Result<StockAdjustmentMilliDto, &'static str> {
        let actual_stock_milli = resolve_milli(self.actual_stock, self.actual_stock_milli)
            .map_err(|_| "Indica el stock real")?;
        Ok(StockAdjustmentMilliDto {
            variant_id: self.variant_id,
            actual_stock_milli,
            reason: self.reason,
            notes: self.notes,
            created_by: self.created_by,
        })
    }
}

// ============================================================
// FILTROS / BÚSQUEDA
// ============================================================

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProductSortBy {
    Name,
    Brand,
    Category,
    CreatedAt,
}

impl ProductSortBy {
    pub fn as_str(&self) -> &'static str {
        match self {
            ProductSortBy::Name => "name",
            ProductSortBy::Brand => "brand",
            ProductSortBy::Category => "category",
            ProductSortBy::CreatedAt => "created_at",
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct ProductFilterDto {
    pub category_id: Option<i32>,
    pub search: Option<String>,
    pub is_active: Option<bool>,
    pub variant_is_active: Option<bool>,
    pub stock_status: Option<StockStatus>,
    /// Solo productos con alguna variante activa sin proveedor.
    pub without_supplier: Option<bool>,
    pub sort_by: Option<ProductSortBy>,
    pub sort_dir: Option<SortDir>,
    pub page: Option<i64>,
    pub page_size: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct KardexFilterDto {
    pub variant_id: Option<i32>,
    pub product_id: Option<i32>,
    pub movement_type: Option<String>,
    pub date_from: Option<NaiveDate>,
    pub date_to: Option<NaiveDate>,
    pub page: Option<i64>,
    pub page_size: Option<i64>,
}

// ============================================================
// RESPUESTAS PAGINADAS
// ============================================================

// ============================================================
// ALERTAS DE STOCK
// ============================================================

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct LowStockItemDto {
    pub variant_id: i32,
    pub product_name: String,
    pub attributes: JsonValue,
    pub barcode: Option<String>,
    pub stock: i32,
    pub stock_min: i32,
    pub stock_status: String,
    /// Existencias exactas en milésimas (1 unidad = 1000).
    pub stock_milli: i64,
}

/// Valoración del inventario activo. Todos los importes están en centavos.
#[derive(Debug, Serialize)]
pub struct InventoryValueDto {
    pub value_at_cost: i64,
    pub potential_sale_value: i64,
    pub variants_without_cost: i64,
    pub negative_stock_variants: i64,
    pub variants_valued: i64,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct ProductStockStatsDto {
    pub product_id: i32,
    pub variant_count: i64,
    pub total_stock: i64,
    /// Suma exacta de existencias en milésimas (1 unidad = 1000).
    pub total_stock_milli: i64,
    pub min_stock_min: i32,
    /// Rango de precios de las variantes activas, en centésimas.
    pub min_price: i64,
    pub max_price: i64,
    /// Variantes activas con stock bajo (pero disponibles) y agotadas.
    pub low_variants: i64,
    pub out_variants: i64,
    /// Variantes activas sin ningún proveedor activo.
    pub without_supplier: i64,
}

/// Datos mínimos para imprimir la etiqueta de una variante. Precio en centavos.
#[derive(Debug, sqlx::FromRow)]
pub struct LabelData {
    pub product_name: String,
    pub attributes: JsonValue,
    pub barcode: Option<String>,
    pub price: i64,
    pub currency_decimals: i16,
}

/// Fila de variante para exportar a Excel. Importes en centavos.
#[derive(Debug, sqlx::FromRow)]
pub struct ExportVariantRow {
    pub variant_id: i32,
    pub product_id: i32,
    pub product_name: String,
    pub brand: Option<String>,
    pub category_name: String,
    pub description: Option<String>,
    pub sku: Option<String>,
    pub barcode: Option<String>,
    pub price: i64,
    pub cost: i64,
    pub stock: i32,
    pub stock_min: i32,
    pub attributes: JsonValue,
    pub allow_negative: bool,
    /// Variante activa y producto activo.
    pub is_active: bool,
    /// Casilla «Caja» y existencias exactas en milésimas.
    pub fractional: bool,
    pub stock_milli: i64,
    /// Proveedores activos enlazados, separados por «; » (vacío = sin proveedor).
    pub suppliers: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct ExportSummaryDto {
    pub active_rows: usize,
    pub inactive_rows: usize,
    pub low_stock_rows: usize,
}

// ============================================================
// IMPORTACIÓN MASIVA (EXCEL)
// ============================================================

#[derive(Debug, Serialize, Clone)]
pub struct ImportRowResult {
    pub row_number: usize,
    pub product_name: String,
    pub sku: Option<String>,
    /// Lo que se va a guardar, para revisar la columna antes de confirmar (unidades menores y milésimas).
    pub price: Option<i64>,
    pub stock_milli: Option<i64>,
    pub status: String, // "new_product" | "existing_product" | "supplier_link" | "skipped_duplicate_sku" | "error"
    pub message: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct ImportSummaryDto {
    pub new_categories: i32,
    pub new_products: i32,
    pub new_variants: i32,
    pub skipped: i32,
    pub errors: i32,
    /// Variantes (nuevas o existentes) a las que se les asigna proveedor.
    pub supplier_links: i32,
    /// Proveedores que se van a crear porque no existían.
    pub new_suppliers: Vec<String>,
    pub rows: Vec<ImportRowResult>,
    pub total_rows: usize,
    pub rows_truncated: bool,
    pub can_execute: bool,
}
