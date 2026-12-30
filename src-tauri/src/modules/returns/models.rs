use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use sqlx::FromRow;

use super::dto::ReturnTotals;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReturnReason {
    Damaged,
    Expired,
    OrderError,
    StoreClosed,
    Other,
}

impl ReturnReason {
    pub fn code(self) -> &'static str {
        match self {
            Self::Damaged => "damaged",
            Self::Expired => "expired",
            Self::OrderError => "order_error",
            Self::StoreClosed => "store_closed",
            Self::Other => "other",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReturnDestination {
    /// El producto vuelve al stock.
    Restock,
    /// Merma: no se repone al stock.
    Waste,
}

impl ReturnDestination {
    pub fn code(self) -> &'static str {
        match self {
            Self::Restock => "restock",
            Self::Waste => "waste",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
pub struct SaleReturn {
    pub id: i64,
    pub sale_id: i32,
    pub customer_id: Option<i32>,
    pub customer_name: Option<String>,
    pub route_id: Option<i32>,
    pub deliverer_id: Option<i32>,
    pub deliverer_name: Option<String>,
    pub return_date: NaiveDate,
    pub reason_code: String,
    pub reason_note: Option<String>,
    pub status: String,
    pub total_value: i64,
    pub total_tax: i64,
    pub total_units: i32,
    pub created_by: String,
    pub created_at: DateTime<Utc>,
    pub voided_at: Option<DateTime<Utc>>,
    pub void_reason: Option<String>,
    pub voided_by: Option<String>,
    /// Parte del valor que bajó la deuda de la venta fiada; el resto es lo que hay que entregar en dinero.
    pub credit_applied: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
pub struct SaleReturnItem {
    pub id: i64,
    pub sale_item_id: i32,
    pub variant_id: i32,
    pub quantity: i32,
    /// Cantidad exacta en milésimas (entera = `quantity × 1000`).
    pub quantity_milli: i64,
    pub destination: String,
    pub value: i64,
    pub tax: i64,
    pub product_name: String,
    pub sku: Option<String>,
    pub attributes: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReturnDetail {
    #[serde(flatten)]
    pub header: SaleReturn,
    pub items: Vec<SaleReturnItem>,
}

#[derive(Debug, Serialize)]
pub struct ReturnListResponse {
    pub data: Vec<SaleReturn>,
    pub total: i64,
    pub page: i64,
    pub page_size: i64,
    pub total_pages: i64,
    pub totals: ReturnTotals,
}

/// Línea de una venta con lo que se puede devolver todavía.
#[derive(Debug, Clone, Serialize, FromRow)]
pub struct ReturnableItem {
    pub sale_item_id: i32,
    pub variant_id: i32,
    pub product_name: String,
    pub sku: Option<String>,
    pub attributes: serde_json::Value,
    pub sold: i32,
    pub returned: i32,
    pub available: i32,
    /// Lo mismo en milésimas (exacto para líneas fraccionarias).
    pub sold_milli: i64,
    pub returned_milli: i64,
    pub available_milli: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct ReturnableSale {
    pub sale_id: i32,
    pub customer_id: Option<i32>,
    pub customer_name: Option<String>,
    pub created_at: DateTime<Utc>,
    pub total: i64,
    pub status: String,
    /// `false` si la venta no admite devolución; `blocked_reason` dice por qué.
    pub returnable: bool,
    pub blocked_reason: Option<String>,
    pub items: Vec<ReturnableItem>,
}

/// Cálculo sin guardar: lo que valdría la devolución.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct ReturnPreviewLine {
    pub sale_item_id: i32,
    pub quantity: i32,
    /// Solo en líneas con fracción: la cantidad exacta.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quantity_milli: Option<i64>,
    pub value: i64,
    pub tax: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct ReturnPreview {
    pub lines: Vec<ReturnPreviewLine>,
    pub total_value: i64,
    pub total_tax: i64,
    pub total_units: i64,
}
