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
use crate::modules::drive_sync::publish::publish_soon;
use crate::modules::suppliers::dto::PaginatedResponse;
use crate::modules::suppliers::supplier_purchases::{
    self, CatalogRow, CreateSupplierPurchaseDto, PurchaseVariantOption, PurchaseVariantSearchDto,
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

/// Productos vinculados al proveedor con stock, costos y presentaciones de compra.
#[tauri::command]
pub async fn list_supplier_purchase_catalog(
    pool: State<'_, DbPool>,
    supplier_id: i32,
) -> Result<Vec<CatalogRow>, String> {
    supplier_purchases::list_supplier_purchase_catalog(&pool, supplier_id)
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
    let result = finish(
        &pool,
        context,
        supplier_purchases::create_supplier_purchase(&pool, dto).await,
    )
    .await;
    // El stock nuevo debe llegar al celular (H-07). Un reenvío por idempotencia no cambió nada.
    if matches!(&result, Ok(detail) if !detail.already_registered) {
        publish_soon(&pool, "compra a proveedor");
    }
    result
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
    let result = finish(
        &pool,
        context,
        supplier_purchases::void_supplier_purchase(&pool, id, dto).await,
    )
    .await;
    // La anulación saca stock: el celular debe enterarse (H-07).
    if result.is_ok() {
        publish_soon(&pool, "anulación de compra");
    }
    result
}
