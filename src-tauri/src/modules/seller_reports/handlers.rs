use tauri::State;

use super::service::{self, RejectedReport, ReportFilter, ReportList, ResolveDto, SellerReport};
use super::validation::{self, ReturnsSummary, SummaryFilter, ValidateDto};
use crate::db::DbPool;

// Sin sesión no hay acceso: `auth::gate` exige sesión a todo comando; la versión
// de escritorio es solo del administrador.

#[tauri::command]
pub async fn list_seller_return_reports(
    pool: State<'_, DbPool>,
    filter: ReportFilter,
) -> Result<ReportList, String> {
    service::list(&pool, filter)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn count_pending_seller_return_reports(pool: State<'_, DbPool>) -> Result<i64, String> {
    service::pending_count(&pool)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn list_rejected_seller_return_reports(
    pool: State<'_, DbPool>,
) -> Result<Vec<RejectedReport>, String> {
    service::list_rejected(&pool)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn resolve_seller_return_report(
    pool: State<'_, DbPool>,
    id: i64,
    dto: ResolveDto,
) -> Result<SellerReport, String> {
    service::resolve(&pool, id, dto)
        .await
        .map_err(|e| e.to_string())
}

/// Acepta, ajusta o rechaza una devolución declarada: solo aquí el stock vuelve al inventario.
#[tauri::command]
pub async fn validate_seller_return_report(
    pool: State<'_, DbPool>,
    id: i64,
    dto: ValidateDto,
) -> Result<SellerReport, String> {
    let report = validation::validate(&pool, id, dto)
        .await
        .map_err(|e| e.to_string())?;
    // El celular se entera de la decisión con la próxima publicación de su agenda.
    crate::modules::drive_sync::publish::publish_soon(&pool, "devolución validada");
    Ok(report)
}

#[tauri::command]
pub async fn seller_returns_summary(
    pool: State<'_, DbPool>,
    filter: SummaryFilter,
) -> Result<ReturnsSummary, String> {
    validation::summary(&pool, filter)
        .await
        .map_err(|e| e.to_string())
}
