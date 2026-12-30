use tauri::State;

use crate::db::DbPool;
use crate::errors::app_error::AppError;
use crate::modules::audit::{
    actor::declared_actor,
    failure::{finish, FailureContext},
    models::AuditModule,
};
use crate::modules::sales::{
    dto::{AssignSaleCustomerDto, CreateSaleDto, SaleFilterDto, SaleListResponse, VoidSaleDto},
    models::SaleDetail,
    service, workday_devices,
    workday_import::{self, WorkdaySalesImportReport},
};

#[tauri::command]
pub async fn import_workday_sales(
    pool: State<'_, DbPool>,
    payload: serde_json::Value,
) -> Result<WorkdaySalesImportReport, String> {
    let report = workday_import::import_workday_sales(&pool, payload)
        .await
        .map_err(|error| error.to_string())?;
    // El celular se entera de lo decidido sobre sus ediciones con la próxima publicación de su agenda.
    if !report.sale_edits.is_empty() {
        crate::modules::drive_sync::publish::publish_soon(&pool, "ediciones de ventas");
    }
    Ok(report)
}

#[tauri::command]
pub async fn list_pending_workday_sales(
    pool: State<'_, DbPool>,
) -> Result<Vec<workday_import::PendingSale>, String> {
    workday_import::list_pending_sales(&pool)
        .await
        .map_err(|error| error.to_string())
}

/// Cuadre de caja de las jornadas de `from` a `to`, por día y vendedor (ADM-01).
#[tauri::command]
pub async fn list_workday_cash(
    pool: State<'_, DbPool>,
    from: chrono::NaiveDate,
    to: chrono::NaiveDate,
) -> Result<Vec<workday_import::WorkdayCashRow>, String> {
    workday_import::list_workday_cash(&pool, from, to)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn retry_workday_import(
    pool: State<'_, DbPool>,
    device_id: String,
    export_id: String,
) -> Result<WorkdaySalesImportReport, String> {
    workday_import::retry_import(&pool, &device_id, &export_id)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn dismiss_workday_sale(
    pool: State<'_, DbPool>,
    device_id: String,
    export_id: String,
    source_sale_id: String,
    reason: String,
) -> Result<(), String> {
    workday_import::dismiss_sale(&pool, &device_id, &export_id, &source_sale_id, &reason)
        .await
        .map_err(|error| error.to_string())
}

/// Vista previa de la firma de un archivo de jornada, sin importarlo.
#[tauri::command]
pub async fn inspect_workday_file(
    pool: State<'_, DbPool>,
    payload: serde_json::Value,
) -> Result<workday_devices::SignatureInspection, String> {
    workday_devices::inspect(&pool, payload)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn list_workday_devices(
    pool: State<'_, DbPool>,
) -> Result<Vec<workday_devices::WorkdayDevice>, String> {
    workday_devices::list_devices(&pool)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn pair_workday_device(
    pool: State<'_, DbPool>,
    dto: workday_devices::PairDeviceDto,
) -> Result<workday_devices::WorkdayDevice, String> {
    workday_devices::pair_device(&pool, dto)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn revoke_workday_device(
    pool: State<'_, DbPool>,
    device_id: String,
) -> Result<workday_devices::WorkdayDevice, String> {
    workday_devices::revoke_device(&pool, &device_id)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn get_workday_sync_policy(
    pool: State<'_, DbPool>,
) -> Result<workday_devices::WorkdaySyncPolicy, String> {
    let mut conn = pool.acquire().await.map_err(|error| error.to_string())?;
    workday_devices::get_policy(&mut conn)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn set_workday_sync_policy(
    pool: State<'_, DbPool>,
    require_signature: bool,
) -> Result<workday_devices::WorkdaySyncPolicy, String> {
    workday_devices::set_require_signature(&pool, require_signature)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn export_inventory_snapshot(
    pool: State<'_, DbPool>,
) -> Result<serde_json::Value, String> {
    crate::modules::drive_sync::publish::stamped_inventory(&pool)
        .await
        .map_err(|error| error.to_string())
}

/// ADM-11 fase 2: por celular, «el inventario incluye hasta la venta N de M».
#[tauri::command]
pub async fn get_applied_progress(
    pool: State<'_, DbPool>,
) -> Result<Vec<workday_import::DeviceProgress>, String> {
    workday_import::applied_progress(&pool)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn create_sale(
    pool: State<'_, DbPool>,
    dto: CreateSaleDto,
) -> Result<SaleDetail, String> {
    let ctx = FailureContext {
        module: AuditModule::Sales,
        action: "create",
        entity_type: Some("sale"),
        entity_id: None,
        actor: declared_actor(&dto.created_by),
    };
    finish(&pool, ctx, service::create_sale(&pool, dto).await).await
}

#[tauri::command]
pub async fn get_sale(pool: State<'_, DbPool>, id: i32) -> Result<SaleDetail, String> {
    service::get_sale(&pool, id)
        .await
        .map_err(|e: AppError| e.to_string())
}

#[tauri::command]
pub async fn assign_sale_customer(
    pool: State<'_, DbPool>,
    id: i32,
    dto: AssignSaleCustomerDto,
) -> Result<SaleDetail, String> {
    let ctx = FailureContext {
        module: AuditModule::Sales,
        action: "assign_customer",
        entity_type: Some("sale"),
        entity_id: Some(id.to_string()),
        actor: declared_actor(&dto.performed_by),
    };
    finish(&pool, ctx, service::assign_customer(&pool, id, dto).await).await
}

#[tauri::command]
pub async fn void_sale(
    pool: State<'_, DbPool>,
    id: i32,
    dto: VoidSaleDto,
) -> Result<SaleDetail, String> {
    let ctx = FailureContext {
        module: AuditModule::Sales,
        action: "void",
        entity_type: Some("sale"),
        entity_id: Some(id.to_string()),
        actor: declared_actor(&dto.performed_by),
    };
    finish(&pool, ctx, service::void_sale(&pool, id, dto).await).await
}

#[tauri::command]
pub async fn list_sales(
    pool: State<'_, DbPool>,
    filter: SaleFilterDto,
) -> Result<SaleListResponse, String> {
    service::list_sales(&pool, filter)
        .await
        .map_err(|e: AppError| e.to_string())
}
