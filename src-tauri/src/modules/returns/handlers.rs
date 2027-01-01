use chrono::NaiveDate;
use tauri::State;

use super::dto::{
    CreateReturnDto, DevolucionesDelPeriodo, ReturnFilterDto, ReturnItemDto, VoidReturnDto,
};
use super::models::{ReturnDetail, ReturnListResponse, ReturnPreview, ReturnableSale};
use super::service;
use crate::db::DbPool;
use crate::errors::app_error::AppError;
use crate::modules::drive_sync::publish::publish_soon;
use crate::modules::audit::{
    actor::declared_actor,
    failure::{finish, FailureContext},
    models::AuditModule,
};

// Sin sesión no hay acceso: `auth::gate::access_for` exige sesión a todo
// comando que no esté en su lista de excepciones, igual que las ventas.

#[tauri::command]
pub async fn create_sale_return(
    pool: State<'_, DbPool>,
    dto: CreateReturnDto,
) -> Result<ReturnDetail, String> {
    let ctx = FailureContext {
        module: AuditModule::Sales,
        action: "return_create",
        entity_type: Some("sale_return"),
        entity_id: None,
        actor: declared_actor(&dto.created_by),
    };
    let result = finish(&pool, ctx, service::create_return(&pool, dto).await).await;
    // Puede bajar un fiado: el celular del vendedor debe ver el saldo nuevo.
    publish_soon(&pool, "devolución");
    result
}

#[tauri::command]
pub async fn preview_sale_return(
    pool: State<'_, DbPool>,
    sale_id: i32,
    items: Vec<ReturnItemDto>,
) -> Result<ReturnPreview, String> {
    service::preview_return(&pool, sale_id, items)
        .await
        .map_err(|e: AppError| e.to_string())
}

#[tauri::command]
pub async fn void_sale_return(
    pool: State<'_, DbPool>,
    id: i64,
    dto: VoidReturnDto,
) -> Result<ReturnDetail, String> {
    let ctx = FailureContext {
        module: AuditModule::Sales,
        action: "return_void",
        entity_type: Some("sale_return"),
        entity_id: Some(id.to_string()),
        actor: declared_actor(&dto.performed_by),
    };
    let result = finish(&pool, ctx, service::void_return(&pool, id, dto).await).await;
    publish_soon(&pool, "devolución anulada");
    result
}

#[tauri::command]
pub async fn get_sale_return(pool: State<'_, DbPool>, id: i64) -> Result<ReturnDetail, String> {
    service::get_return(&pool, id)
        .await
        .map_err(|e: AppError| e.to_string())
}

#[tauri::command]
pub async fn get_returnable_sale(
    pool: State<'_, DbPool>,
    sale_id: i32,
) -> Result<ReturnableSale, String> {
    service::get_returnable_sale(&pool, sale_id)
        .await
        .map_err(|e: AppError| e.to_string())
}

#[tauri::command]
pub async fn list_sale_returns(
    pool: State<'_, DbPool>,
    filter: ReturnFilterDto,
) -> Result<ReturnListResponse, String> {
    service::list_returns(&pool, filter)
        .await
        .map_err(|e: AppError| e.to_string())
}

#[tauri::command]
pub async fn get_devoluciones_del_periodo(
    pool: State<'_, DbPool>,
    persona: i32,
    desde: NaiveDate,
    hasta: NaiveDate,
) -> Result<DevolucionesDelPeriodo, String> {
    service::devoluciones_del_periodo(&pool, persona, desde, hasta)
        .await
        .map_err(|e: AppError| e.to_string())
}
