use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::models::{ReturnDestination, ReturnReason};

#[derive(Debug, Clone, Deserialize)]
pub struct ReturnItemDto {
    pub sale_item_id: i32,
    pub quantity: i32,
    pub destination: ReturnDestination,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateReturnDto {
    /// Obligatoria: un doble clic o un reintento devuelven la misma devolución.
    pub idempotency_key: Uuid,
    pub sale_id: i32,
    /// Ruta y entregador reales (módulo de entregas); llaves foráneas desde la migración 065.
    #[serde(default)]
    pub route_id: Option<i32>,
    #[serde(default)]
    pub deliverer_id: Option<i32>,
    #[serde(default)]
    pub deliverer_name: Option<String>,
    pub return_date: NaiveDate,
    pub reason_code: ReturnReason,
    #[serde(default)]
    pub reason_note: Option<String>,
    pub items: Vec<ReturnItemDto>,
    #[serde(default)]
    pub created_by: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct VoidReturnDto {
    pub reason: String,
    #[serde(default)]
    pub performed_by: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
pub struct ReturnFilterDto {
    pub date_from: Option<NaiveDate>,
    pub date_to: Option<NaiveDate>,
    pub route_id: Option<i32>,
    pub deliverer_id: Option<i32>,
    pub reason_code: Option<ReturnReason>,
    pub sale_id: Option<i32>,
    /// `confirmed` | `voided`; sin valor, ambas.
    pub status: Option<String>,
    pub page: Option<i64>,
    pub page_size: Option<i64>,
}

/// Totales de las devoluciones CONFIRMADAS que cumplen el filtro.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ReturnTotals {
    pub count: i64,
    pub units: i64,
    pub value: i64,
    pub tax: i64,
}

/// Resultado de `devoluciones_del_periodo`, pensado para la nómina.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DevolucionesDelPeriodo {
    pub persona: i32,
    pub desde: NaiveDate,
    pub hasta: NaiveDate,
    /// Valor devuelto en centésimas, IVA incluido (mismo criterio que el total de la venta).
    pub total_value: i64,
    /// IVA contenido en ese valor.
    pub total_tax: i64,
    pub total_units: i64,
    pub return_count: i64,
}
