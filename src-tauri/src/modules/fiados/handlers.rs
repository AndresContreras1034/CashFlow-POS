use chrono::NaiveDate;
use tauri::State;

use super::service::{
    self, CreateFiadoDto, CustomerPaymentDto, CustomerPaymentPlan, FiadoDetail, FiadoFilter, FiadoList, PaymentDto, RejectedImport, VoidDto,
};
use crate::db::DbPool;
use crate::modules::drive_sync::publish::publish_soon;

// Sin sesión no hay acceso: `auth::gate` exige sesión a todo comando; la versión
// de escritorio es solo del administrador.

#[tauri::command]
pub async fn list_fiados(pool: State<'_, DbPool>, filter: FiadoFilter) -> Result<FiadoList, String> {
    service::list(&pool, filter).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_fiado_totals(
    pool: State<'_, DbPool>,
    today: NaiveDate,
) -> Result<service::FiadoTotals, String> {
    service::totals(&pool, today).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_fiado(
    pool: State<'_, DbPool>,
    id: i64,
    today: NaiveDate,
) -> Result<FiadoDetail, String> {
    service::get(&pool, id, today).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn create_fiado(
    pool: State<'_, DbPool>,
    dto: CreateFiadoDto,
    today: NaiveDate,
) -> Result<i64, String> {
    service::create(&pool, dto, today).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn register_fiado_payment(
    pool: State<'_, DbPool>,
    fiado_id: i64,
    dto: PaymentDto,
) -> Result<i64, String> {
    let result = service::register_payment(&pool, fiado_id, dto)
        .await
        .map_err(|e| e.to_string());
    // El celular del vendedor debe ver el saldo nuevo.
    publish_soon(&pool, "fiado");
    result
}

/// ADM-09: cómo se repartiría un abono del cliente (no escribe nada).
#[tauri::command]
pub async fn preview_customer_fiado_payment(
    pool: State<'_, DbPool>,
    customer_id: i32,
    amount: i64,
) -> Result<CustomerPaymentPlan, String> {
    service::preview_customer_payment(&pool, customer_id, amount).await.map_err(|e| e.to_string())
}

/// ADM-09: abono por cliente, repartido al fiado más viejo primero.
#[tauri::command]
pub async fn register_customer_fiado_payment(
    pool: State<'_, DbPool>,
    customer_id: i32,
    dto: CustomerPaymentDto,
) -> Result<CustomerPaymentPlan, String> {
    let result = service::register_customer_payment(&pool, customer_id, dto).await.map_err(|e| e.to_string());
    // El celular del vendedor debe ver el saldo nuevo.
    publish_soon(&pool, "fiado");
    result
}

#[tauri::command]
pub async fn void_fiado_payment(
    pool: State<'_, DbPool>,
    payment_id: i64,
    dto: VoidDto,
) -> Result<i64, String> {
    let result = service::void_payment(&pool, payment_id, dto)
        .await
        .map_err(|e| e.to_string());
    // El celular del vendedor debe ver el saldo nuevo.
    publish_soon(&pool, "fiado");
    result
}

#[tauri::command]
pub async fn void_fiado(pool: State<'_, DbPool>, id: i64, dto: VoidDto) -> Result<(), String> {
    let result = service::void(&pool, id, dto).await.map_err(|e| e.to_string());
    // El celular del vendedor debe ver el saldo nuevo.
    publish_soon(&pool, "fiado");
    result
}

#[tauri::command]
pub async fn write_off_fiado(pool: State<'_, DbPool>, id: i64, dto: VoidDto) -> Result<(), String> {
    let result = service::write_off(&pool, id, dto).await.map_err(|e| e.to_string());
    publish_soon(&pool, "fiado");
    result
}

#[tauri::command]
pub async fn list_rejected_fiado_imports(
    pool: State<'_, DbPool>,
) -> Result<Vec<RejectedImport>, String> {
    service::list_rejected(&pool).await.map_err(|e| e.to_string())
}
