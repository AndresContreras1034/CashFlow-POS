use tauri::State;

use crate::db::DbPool;
use crate::modules::drive_sync::publish::publish_soon;
use crate::errors::app_error::AppError;
use crate::modules::audit::{
    actor::declared_actor,
    failure::{finish, FailureContext},
    models::AuditModule,
};
use crate::modules::customers::{
    dto::{
        CreateCustomerDto, CustomerFilterDto, PaginatedResponse, SetCustomerActiveDto,
        UpdateCustomerDto,
    },
    import::{self, CustomerImportDto, ImportPreview, ImportResult},
    duplicates::{self, CustomerBrief, DuplicateReport, MergeDto, MergeResult},
    models::{Customer, CustomerName, CustomerOverview},
    service,
};

#[tauri::command]
pub async fn list_customers(
    pool: State<'_, DbPool>,
    filter: CustomerFilterDto,
) -> Result<PaginatedResponse<CustomerOverview>, String> {
    service::list_customers(&pool, filter)
        .await
        .map_err(|error: AppError| error.to_string())
}

#[tauri::command]
pub async fn get_customer(pool: State<'_, DbPool>, id: i32) -> Result<CustomerOverview, String> {
    service::get_customer(&pool, id)
        .await
        .map_err(|error: AppError| error.to_string())
}

#[tauri::command]
pub async fn get_customer_names(
    pool: State<'_, DbPool>,
    ids: Vec<i32>,
) -> Result<Vec<CustomerName>, String> {
    service::get_customer_names(&pool, ids)
        .await
        .map_err(|error: AppError| error.to_string())
}

/// Una tienda de ruta sale de los clientes asignados: si el cambio salió bien, se publica a los
/// celulares a los pocos segundos (nombre, dirección, teléfono o si sigue activa).
fn published<T>(pool: &DbPool, result: Result<T, String>) -> Result<T, String> {
    if result.is_ok() {
        publish_soon(pool, "tienda");
    }
    result
}

#[tauri::command]
pub async fn create_customer(
    pool: State<'_, DbPool>,
    dto: CreateCustomerDto,
) -> Result<Customer, String> {
    let context = FailureContext {
        module: AuditModule::Customers,
        action: "create",
        entity_type: Some("customer"),
        entity_id: None,
        actor: declared_actor(&dto.created_by),
    };
    published(&pool, finish(&pool, context, service::create_customer(&pool, dto).await).await)
}

#[tauri::command]
pub async fn update_customer(
    pool: State<'_, DbPool>,
    id: i32,
    dto: UpdateCustomerDto,
) -> Result<Customer, String> {
    let context = FailureContext {
        module: AuditModule::Customers,
        action: "update",
        entity_type: Some("customer"),
        entity_id: Some(id.to_string()),
        actor: declared_actor(&dto.updated_by),
    };
    published(
        &pool,
        finish(
            &pool,
            context,
            service::update_customer(&pool, id, dto).await,
        )
        .await,
    )
}

#[tauri::command]
pub async fn set_customer_active(
    pool: State<'_, DbPool>,
    id: i32,
    dto: SetCustomerActiveDto,
) -> Result<Customer, String> {
    let context = FailureContext {
        module: AuditModule::Customers,
        action: "set_active",
        entity_type: Some("customer"),
        entity_id: Some(id.to_string()),
        actor: declared_actor(&dto.updated_by),
    };
    published(
        &pool,
        finish(
            &pool,
            context,
            service::set_customer_active(&pool, id, dto).await,
        )
        .await,
    )
}

/// Vista previa del alta masiva de tiendas (no escribe nada).
#[tauri::command]
pub async fn preview_customer_import(
    pool: State<'_, DbPool>,
    dto: CustomerImportDto,
) -> Result<ImportPreview, String> {
    import::preview_customer_import(&pool, dto)
        .await
        .map_err(|error: AppError| error.to_string())
}

/// Aplica el alta masiva en una sola transacción (todo o nada, idempotente).
#[tauri::command]
pub async fn apply_customer_import(
    pool: State<'_, DbPool>,
    dto: CustomerImportDto,
) -> Result<ImportResult, String> {
    let context = FailureContext {
        module: AuditModule::Customers,
        action: "import_customers",
        entity_type: Some("customer_import"),
        entity_id: None,
        actor: declared_actor(&dto.created_by),
    };
    published(&pool, finish(&pool, context, import::apply_customer_import(&pool, dto).await).await)
}

/// ADM-14: clientes creados en los últimos días (los de la calle).
#[tauri::command]
pub async fn list_new_customers(pool: State<'_, DbPool>, days: i64) -> Result<Vec<CustomerBrief>, String> {
    duplicates::list_new_customers(&pool, days).await.map_err(|error: AppError| error.to_string())
}

/// ADM-14: grupos de clientes que parecen el mismo negocio.
#[tauri::command]
pub async fn find_duplicate_customers(pool: State<'_, DbPool>, only_new_days: Option<i64>) -> Result<DuplicateReport, String> {
    duplicates::find_duplicate_groups(&pool, only_new_days).await.map_err(|error: AppError| error.to_string())
}

/// ADM-14: fusiona un duplicado en el cliente que se conserva (todo se mueve; nada se borra).
#[tauri::command]
pub async fn merge_customers(pool: State<'_, DbPool>, dto: MergeDto) -> Result<MergeResult, String> {
    let context = FailureContext {
        module: AuditModule::Customers,
        action: "merge_customers",
        entity_type: Some("customer"),
        entity_id: Some(dto.keep_id.to_string()),
        actor: declared_actor(&dto.performed_by),
    };
    published(&pool, finish(&pool, context, duplicates::merge_customers(&pool, dto).await).await)
}
