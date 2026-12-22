//! Comandos Tauri del pago al personal. Por defecto del `auth::gate` todos
//! exigen sesión iniciada; la app no tiene roles, así que cualquier usuario con
//! sesión (los usuarios los crea el administrador) accede. Cada cambio queda
//! en la auditoría.

use chrono::NaiveDate;
use tauri::State;

use super::calc::PeriodKind;
use super::service::{
    self, CloseResult, PayrollPreview, PayrollProfile, PayrollSettings, SavePayrollProfileDto,
    SavePayrollSettingsDto, Settlement,
};
use crate::db::DbPool;

#[tauri::command]
pub async fn get_payroll_settings(pool: State<'_, DbPool>) -> Result<PayrollSettings, String> {
    service::get_settings(&pool).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn save_payroll_settings(
    pool: State<'_, DbPool>,
    dto: SavePayrollSettingsDto,
) -> Result<PayrollSettings, String> {
    service::save_settings(&pool, dto).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn list_payroll_profiles(pool: State<'_, DbPool>) -> Result<Vec<PayrollProfile>, String> {
    service::list_profiles(&pool).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn save_payroll_profile(
    pool: State<'_, DbPool>,
    dto: SavePayrollProfileDto,
) -> Result<PayrollProfile, String> {
    service::save_profile(&pool, dto).await.map_err(|e| e.to_string())
}

/// `on`: cualquier día del período que se quiere ver.
#[tauri::command]
pub async fn get_payroll_preview(
    pool: State<'_, DbPool>,
    period_kind: String,
    on: NaiveDate,
) -> Result<PayrollPreview, String> {
    let kind = PeriodKind::parse(&period_kind).map_err(|e| e.to_string())?;
    service::preview(&pool, kind, on).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn close_payroll(
    pool: State<'_, DbPool>,
    period_kind: String,
    on: NaiveDate,
    worker_ids: Vec<String>,
    warnings: Vec<String>,
) -> Result<CloseResult, String> {
    let kind = PeriodKind::parse(&period_kind).map_err(|e| e.to_string())?;
    service::close_period(&pool, kind, on, worker_ids, warnings)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn list_payroll_settlements(
    pool: State<'_, DbPool>,
    limit: Option<i64>,
) -> Result<Vec<Settlement>, String> {
    service::list_settlements(&pool, limit.unwrap_or(200))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn mark_payroll_paid(
    pool: State<'_, DbPool>,
    id: i64,
    paid_on: NaiveDate,
    note: Option<String>,
) -> Result<Settlement, String> {
    service::mark_paid(&pool, id, paid_on, note)
        .await
        .map_err(|e| e.to_string())
}
