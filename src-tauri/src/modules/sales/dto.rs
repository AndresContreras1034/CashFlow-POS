use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::modules::sales::models::PaymentMethod;
use crate::modules::sales::models::SaleStatus;

#[derive(Debug, Deserialize)]
pub struct CreateSaleItemDto {
    pub variant_id: i32,
    pub quantity: i32,
    pub discount: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct CreateSalePaymentDto {
    pub method: PaymentMethod,
    pub amount: i64,
}

#[derive(Debug, Deserialize)]
pub struct CreateSaleDto {
    pub customer_id: Option<i32>,
    pub items: Vec<CreateSaleItemDto>,
    pub payments: Vec<CreateSalePaymentDto>,
    pub discount: Option<i64>,
    pub cash_received: Option<i64>,
    pub notes: Option<String>,
    pub courtesy_reason: Option<String>,
    pub created_by: Option<String>,
    /// Reintentos con la misma clave devuelven la venta original.
    #[serde(default)]
    pub idempotency_key: Option<Uuid>,
}

#[derive(Debug, Deserialize)]
pub struct VoidSaleDto {
    pub target_status: SaleStatus,
    pub reason: String,
    pub performed_by: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct AssignSaleCustomerDto {
    /// `None` deja la venta sin cliente (consumidor final).
    pub customer_id: Option<i32>,
    pub performed_by: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
pub struct SaleFilterDto {
    pub status: Option<String>,
    pub customer_id: Option<i32>,
    pub date_from: Option<NaiveDate>,
    pub date_to: Option<NaiveDate>,
    pub sale_id: Option<i32>,
    pub payment_method: Option<String>,
    /// `edited` (editadas por el vendedor), `returns` (con devolución, de dinero o informada) o
    /// `regret` (con arrepentimiento informado). Vacío = todas.
    pub mark: Option<String>,
    pub page: Option<i64>,
    pub page_size: Option<i64>,
}

#[derive(Debug, Serialize)]
pub struct PaginatedResponse<T> {
    pub data: Vec<T>,
    pub total: i64,
    pub page: i64,
    pub page_size: i64,
    pub total_pages: i64,
}

#[derive(Debug, Serialize)]
pub struct SaleListResponse {
    pub data: Vec<crate::modules::sales::models::Sale>,
    /// Etiquetas («Editada», devoluciones, arrepentimientos) de las ventas de esta página.
    pub marks: Vec<SaleMarks>,
    pub total: i64,
    pub page: i64,
    pub page_size: i64,
    pub total_pages: i64,
    pub total_amount: i64,
}

/// Lo que el historial rotula de una venta (solo lectura; no cambia nada del negocio).
#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct SaleMarks {
    pub sale_id: i32,
    /// Revisión aplicada de la venta (0 = nunca editada).
    pub revision: i32,
    /// Ediciones del celular que esperan decisión (en revisión o huérfanas).
    pub edits_pending: i64,
    /// Informes de devolución del vendedor vinculados a la venta.
    pub return_reports: i64,
    /// Informes de arrepentimiento vinculados a la venta.
    pub regret_reports: i64,
    /// Devoluciones de dinero confirmadas.
    pub money_returns: i64,
}

impl SaleListResponse {
    pub fn new(
        data: Vec<crate::modules::sales::models::Sale>,
        marks: Vec<SaleMarks>,
        total: i64,
        page: i64,
        page_size: i64,
        total_amount: i64,
    ) -> Self {
        let total_pages = if page_size > 0 {
            (total + page_size - 1) / page_size
        } else {
            0
        };
        Self {
            data,
            marks,
            total,
            page,
            page_size,
            total_pages,
            total_amount,
        }
    }
}

impl<T> PaginatedResponse<T> {
    pub fn new(data: Vec<T>, total: i64, page: i64, page_size: i64) -> Self {
        let total_pages = if page_size > 0 {
            (total + page_size - 1) / page_size
        } else {
            0
        };
        Self {
            data,
            total,
            page,
            page_size,
            total_pages,
        }
    }
}
