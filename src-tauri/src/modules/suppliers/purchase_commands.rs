//! Comandos Tauri de las facturas de compra. Como todo comando de negocio, exigen
//! sesión iniciada (`auth::gate`), igual que el resto del módulo de proveedores.

use tauri::State;

use crate::db::DbPool;
use crate::errors::app_error::AppError;
use crate::modules::audit::{
    actor::declared_actor,
    failure::{finish, FailureContext},
    models::AuditModule,
};
use crate::modules::suppliers::dto::PaginatedResponse;
use crate::modules::suppliers::supplier_purchases::{
    self, CreateSupplierPurchaseDto, PurchaseVariantOption, PurchaseVariantSearchDto,
    SupplierPurchase, SupplierPurchaseDetail, SupplierPurchaseFilterDto, VoidSupplierPurchaseDto,
};

#[tauri::command]
pub async fn list_supplier_purchases(
    pool: State<'_, DbPool>,
    filter: SupplierPurchaseFilterDto,
) -> Result<PaginatedResponse<SupplierPurchase>, String> {
    supplier_purchases::list_supplier_purchases(&pool, filter)
        .await
        .map_err(|error: AppError| error.to_string())
}

#[tauri::command]
pub async fn get_supplier_purchase(
    pool: State<'_, DbPool>,
    id: i32,
) -> Result<SupplierPurchaseDetail, String> {
    supplier_purchases::get_supplier_purchase(&pool, id)
        .await
        .map_err(|error: AppError| error.to_string())
}

#[tauri::command]
pub async fn search_purchase_variants(
    pool: State<'_, DbPool>,
    dto: PurchaseVariantSearchDto,
) -> Result<Vec<PurchaseVariantOption>, String> {
    supplier_purchases::search_purchase_variants(&pool, dto)
        .await
        .map_err(|error: AppError| error.to_string())
}

#[tauri::command]
pub async fn create_supplier_purchase(
    pool: State<'_, DbPool>,
    dto: CreateSupplierPurchaseDto,
) -> Result<SupplierPurchaseDetail, String> {
    let context = FailureContext {
        module: AuditModule::Suppliers,
        action: "supplier_purchase_create",
        entity_type: Some("supplier"),
        entity_id: Some(dto.supplier_id.to_string()),
        actor: declared_actor(&dto.created_by),
    };
    finish(
        &pool,
        context,
        supplier_purchases::create_supplier_purchase(&pool, dto).await,
    )
    .await
}

#[tauri::command]
pub async fn void_supplier_purchase(
    pool: State<'_, DbPool>,
    id: i32,
    dto: VoidSupplierPurchaseDto,
) -> Result<SupplierPurchaseDetail, String> {
    let context = FailureContext {
        module: AuditModule::Suppliers,
        action: "supplier_purchase_void",
        entity_type: Some("supplier_purchase"),
        entity_id: Some(id.to_string()),
        actor: declared_actor(&dto.voided_by),
    };
    finish(
        &pool,
        context,
        supplier_purchases::void_supplier_purchase(&pool, id, dto).await,
    )
    .await
}
