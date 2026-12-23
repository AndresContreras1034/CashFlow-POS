use tauri::State;

use super::service::{self, RejectedReport, ReportFilter, ReportList, ResolveDto, SellerReport};
use super::money::{self, CandidateSale, MoneyReturnDto};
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

/// Vincula a mano un informe por validar con una venta del PC.
#[tauri::command]
pub async fn link_seller_return_report(
    pool: State<'_, DbPool>,
    id: i64,
    sale_id: i32,
    performed_by: Option<String>,
) -> Result<SellerReport, String> {
    let report = money::link_to_sale(&pool, id, sale_id, performed_by)
        .await
        .map_err(|e| e.to_string())?;
    crate::modules::drive_sync::publish::publish_soon(&pool, "informe vinculado a una venta");
    Ok(report)
}

/// Deja un informe «sin venta».
#[tauri::command]
pub async fn unlink_seller_return_report(
    pool: State<'_, DbPool>,
    id: i64,
    performed_by: Option<String>,
) -> Result<SellerReport, String> {
    let report = money::unlink(&pool, id, performed_by)
        .await
        .map_err(|e| e.to_string())?;
    crate::modules::drive_sync::publish::publish_soon(&pool, "informe sin venta");
    Ok(report)
}

/// Ventas del vendedor que se pueden vincular a un informe.
#[tauri::command]
pub async fn search_sales_for_return_report(
    pool: State<'_, DbPool>,
    id: i64,
    text: Option<String>,
) -> Result<Vec<CandidateSale>, String> {
    money::search_sales(&pool, id, text)
        .await
        .map_err(|e| e.to_string())
}

/// Informes atribuidos a una venta (detalle de la venta).
#[tauri::command]
pub async fn list_seller_return_reports_for_sale(
    pool: State<'_, DbPool>,
    sale_id: i32,
) -> Result<Vec<SellerReport>, String> {
    service::list_for_sale(&pool, sale_id)
        .await
        .map_err(|e| e.to_string())
}

/// Registra la devolución de dinero de un informe validado, sin volver a subir stock.
#[tauri::command]
pub async fn return_money_for_seller_report(
    pool: State<'_, DbPool>,
    id: i64,
    dto: Option<MoneyReturnDto>,
) -> Result<crate::modules::returns::models::ReturnDetail, String> {
    let detail = money::return_money(&pool, id, dto.unwrap_or_default())
        .await
        .map_err(|e| e.to_string())?;
    crate::modules::drive_sync::publish::publish_soon(&pool, "devolución de dinero registrada");
    Ok(detail)
}
