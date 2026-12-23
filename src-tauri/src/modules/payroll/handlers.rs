//! Comandos Tauri del pago al personal. Por defecto del `auth::gate` todos
//! exigen sesión iniciada. La versión de escritorio la usa solo el
//! administrador. Cada cambio queda en la auditoría.

use chrono::NaiveDate;
use tauri::State;

use super::calc::{PeriodKind, ProrationConfig, ProrationMethod};
use super::service::{
    self, CloseResult, PayrollDueNotice, PayrollPreview, PayrollProfile, PayrollSettings,
    ProrationPreview, SavePayrollCycleDto, SavePayrollProfileDto, SavePayrollSettingsDto, Settlement,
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

/// Vista previa del prorrateo con la configuración que se está editando (no la guarda).
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn preview_payroll_proration(
    pool: State<'_, DbPool>,
    salary: i64,
    salary_period: String,
    pay_kind: String,
    method: String,
    days_weekly: i32,
    days_biweekly: i32,
    days_monthly: i32,
    on: NaiveDate,
) -> Result<ProrationPreview, String> {
    let config = ProrationConfig {
        method: ProrationMethod::parse(&method).map_err(|e| e.to_string())?,
        weekly: days_weekly,
        biweekly: days_biweekly,
        monthly: days_monthly,
    };
    let salary_period = PeriodKind::parse(&salary_period).map_err(|e| e.to_string())?;
    let pay_kind = PeriodKind::parse(&pay_kind).map_err(|e| e.to_string())?;
    service::preview_proration(&pool, salary, salary_period, pay_kind, config, on)
        .await
        .map_err(|e| e.to_string())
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

/// Ciclo de corte (calendario, cada N días o día de pago).
#[tauri::command]
pub async fn save_payroll_cycle(
    pool: State<'_, DbPool>,
    dto: SavePayrollCycleDto,
) -> Result<PayrollSettings, String> {
    service::save_cycle(&pool, dto).await.map_err(|e| e.to_string())
}

/// Reserva para anticipos de una persona (puntos básicos del total a pagar).
#[tauri::command]
pub async fn save_payroll_advance_reserve(
    pool: State<'_, DbPool>,
    worker_id: String,
    advance_reserve_bps: i32,
) -> Result<PayrollProfile, String> {
    service::save_advance_reserve(&pool, &worker_id, advance_reserve_bps)
        .await
        .map_err(|e| e.to_string())
}

/// Aviso de pago próximo (0–5 días). `None` sin ciclo configurado o si aún falta más.
#[tauri::command]
pub async fn get_payroll_due_notice(
    pool: State<'_, DbPool>,
) -> Result<Option<PayrollDueNotice>, String> {
    service::payroll_due_notice_today(&pool)
        .await
        .map_err(|e| e.to_string())
}
