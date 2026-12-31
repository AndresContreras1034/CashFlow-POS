use tauri::{AppHandle, State};

use crate::db::DbPool;
use crate::modules::drive_sync::publish::publish_soon;
use crate::modules::inventory::{dto::ExportSummaryDto, export};
use crate::modules::inventory::{
    dto::{
        CreateCategoryDto, CreateProductDto, CreateVariantDto, InventoryValueDto, KardexFilterDto,
        LowStockItemDto, PaginatedResponse, ProductFilterDto, ProductStockStatsDto,
        StockAdjustmentInput, StockEntryInput, StockOutInput, UpdateCategoryDto, UpdateProductDto,
        UpdateVariantDto,
    },
    models::{
        Category, MovementWithDetails, Product, ProductVariant, ProductWithCategory,
        VariantWithProduct,
    },
    service,
};

/// Si el cambio salió bien, avisa al publicador: el inventario llega a los celulares a los pocos
/// segundos, sin esperar la hora diaria ni pulsar «Publicar ahora».
fn published<T>(pool: &DbPool, result: Result<T, String>, reason: &'static str) -> Result<T, String> {
    if result.is_ok() {
        publish_soon(pool, reason);
    }
    result
}

// ============================================================
// CATEGORÍAS
// ============================================================

#[tauri::command]
pub async fn list_categories(pool: State<'_, DbPool>) -> Result<Vec<Category>, String> {
    service::list_categories(&pool)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_category(pool: State<'_, DbPool>, id: i32) -> Result<Category, String> {
    service::get_category(&pool, id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn create_category(
    pool: State<'_, DbPool>,
    dto: CreateCategoryDto,
) -> Result<Category, String> {
    published(
        &pool,
        service::create_category(&pool, dto)
            .await
            .map_err(|e| e.to_string()),
        "categoría",
    )
}

#[tauri::command]
pub async fn update_category(
    pool: State<'_, DbPool>,
    id: i32,
    dto: UpdateCategoryDto,
) -> Result<Category, String> {
    published(
        &pool,
        service::update_category(&pool, id, dto)
            .await
            .map_err(|e| e.to_string()),
        "categoría",
    )
}

// ============================================================
// PRODUCTOS
// ============================================================

#[tauri::command]
pub async fn list_products(
    pool: State<'_, DbPool>,
    filter: ProductFilterDto,
) -> Result<PaginatedResponse<ProductWithCategory>, String> {
    service::list_products(&pool, filter)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_product(pool: State<'_, DbPool>, id: i32) -> Result<ProductWithCategory, String> {
    service::get_product(&pool, id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn create_product(
    pool: State<'_, DbPool>,
    dto: CreateProductDto,
) -> Result<Product, String> {
    published(
        &pool,
        service::create_product(&pool, dto)
            .await
            .map_err(|e| e.to_string()),
        "producto",
    )
}

#[tauri::command]
pub async fn update_product(
    pool: State<'_, DbPool>,
    id: i32,
    dto: UpdateProductDto,
) -> Result<Product, String> {
    published(
        &pool,
        service::update_product(&pool, id, dto)
            .await
            .map_err(|e| e.to_string()),
        "producto",
    )
}

#[tauri::command]
pub async fn deactivate_product(pool: State<'_, DbPool>, id: i32) -> Result<Product, String> {
    published(
        &pool,
        service::deactivate_product(&pool, id)
            .await
            .map_err(|e| e.to_string()),
        "producto",
    )
}

// ============================================================
// VARIANTES
// ============================================================

#[tauri::command]
pub async fn list_variants(
    pool: State<'_, DbPool>,
    product_id: i32,
) -> Result<Vec<ProductVariant>, String> {
    service::list_variants(&pool, product_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_variant(pool: State<'_, DbPool>, id: i32) -> Result<ProductVariant, String> {
    service::get_variant(&pool, id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn find_by_barcode(
    pool: State<'_, DbPool>,
    barcode: String,
) -> Result<VariantWithProduct, String> {
    service::find_by_barcode(&pool, &barcode)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn search_variants(
    pool: State<'_, DbPool>,
    query: String,
) -> Result<Vec<VariantWithProduct>, String> {
    service::search_variants(&pool, &query)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn create_variant(
    pool: State<'_, DbPool>,
    dto: CreateVariantDto,
) -> Result<ProductVariant, String> {
    published(
        &pool,
        service::create_variant(&pool, dto)
            .await
            .map_err(|e| e.to_string()),
        "variante",
    )
}

#[tauri::command]
pub async fn update_variant(
    pool: State<'_, DbPool>,
    id: i32,
    dto: UpdateVariantDto,
) -> Result<ProductVariant, String> {
    published(
        &pool,
        service::update_variant(&pool, id, dto)
            .await
            .map_err(|e| e.to_string()),
        "variante",
    )
}

#[tauri::command]
pub async fn generate_internal_barcode(pool: State<'_, DbPool>) -> Result<String, String> {
    service::generate_internal_barcode(&pool)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn print_variant_labels(
    pool: State<'_, DbPool>,
    variant_id: i32,
    copies: u32,
) -> Result<(), String> {
    service::print_variant_labels(&pool, variant_id, copies)
        .await
        .map_err(|e| e.to_string())
}

// ============================================================
// MOVIMIENTOS DE STOCK
// ============================================================

#[tauri::command]
pub async fn register_stock_entry(
    pool: State<'_, DbPool>,
    dto: StockEntryInput,
) -> Result<ProductVariant, String> {
    let dto = dto.into_milli().map_err(str::to_string)?;
    published(
        &pool,
        service::register_stock_entry_milli(&pool, dto)
            .await
            .map_err(|e| e.to_string()),
        "existencias",
    )
}

#[tauri::command]
pub async fn register_initial_stock(
    pool: State<'_, DbPool>,
    dto: StockEntryInput,
) -> Result<ProductVariant, String> {
    let dto = dto.into_milli().map_err(str::to_string)?;
    published(
        &pool,
        service::register_initial_stock_milli(&pool, dto)
            .await
            .map_err(|e| e.to_string()),
        "existencias",
    )
}

#[tauri::command]
pub async fn register_manual_entry(
    pool: State<'_, DbPool>,
    dto: StockEntryInput,
) -> Result<ProductVariant, String> {
    let dto = dto.into_milli().map_err(str::to_string)?;
    published(
        &pool,
        service::register_manual_entry_milli(&pool, dto)
            .await
            .map_err(|e| e.to_string()),
        "existencias",
    )
}

#[tauri::command]
pub async fn register_manual_out(
    pool: State<'_, DbPool>,
    dto: StockOutInput,
) -> Result<ProductVariant, String> {
    let dto = dto.into_milli().map_err(str::to_string)?;
    published(
        &pool,
        service::register_manual_out_milli(&pool, dto)
            .await
            .map_err(|e| e.to_string()),
        "existencias",
    )
}

#[tauri::command]
pub async fn adjust_stock(
    pool: State<'_, DbPool>,
    dto: StockAdjustmentInput,
) -> Result<ProductVariant, String> {
    let dto = dto.into_milli().map_err(str::to_string)?;
    published(
        &pool,
        service::adjust_stock_milli(&pool, dto)
            .await
            .map_err(|e| e.to_string()),
        "existencias",
    )
}

// ============================================================
// KARDEX
// ============================================================

#[tauri::command]
pub async fn get_kardex(
    pool: State<'_, DbPool>,
    filter: KardexFilterDto,
) -> Result<PaginatedResponse<MovementWithDetails>, String> {
    service::get_kardex(&pool, filter)
        .await
        .map_err(|e| e.to_string())
}

// ============================================================
// ALERTAS
// ============================================================

#[tauri::command]
pub async fn get_low_stock(pool: State<'_, DbPool>) -> Result<Vec<LowStockItemDto>, String> {
    service::get_low_stock(&pool)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_inventory_value(pool: State<'_, DbPool>) -> Result<InventoryValueDto, String> {
    service::get_inventory_value(&pool)
        .await
        .map_err(|e| e.to_string())
}

/// ADM-15: productos o variantes desactivados que aún tienen existencias.
#[tauri::command]
pub async fn list_inactive_stock(
    pool: State<'_, DbPool>,
) -> Result<crate::modules::inventory::inactive::InactiveStockReport, String> {
    crate::modules::inventory::inactive::list_inactive_stock(&pool)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_product_stock_stats(
    pool: State<'_, DbPool>,
    product_ids: Vec<i32>,
) -> Result<Vec<ProductStockStatsDto>, String> {
    service::get_product_stock_stats(&pool, product_ids)
        .await
        .map_err(|e| e.to_string())
}

use crate::modules::inventory::{dto::ImportSummaryDto, import};

#[tauri::command]
pub async fn preview_import_inventory(
    pool: State<'_, DbPool>,
    file_path: String,
) -> Result<ImportSummaryDto, String> {
    import::preview_import(&pool, &file_path)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn execute_import_inventory(
    app: AppHandle,
    pool: State<'_, DbPool>,
    file_path: String,
    actor: Option<String>,
) -> Result<ImportSummaryDto, String> {
    let actor = crate::modules::audit::actor::declared_actor(&actor);
    // La primera carga no tiene nada que proteger: no se exige la copia (ni su contraseña).
    let has_products: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM products)")
        .fetch_one(&*pool)
        .await
        .map_err(|e| e.to_string())?;
    if has_products {
        let default_dir = crate::modules::backup::handlers::default_backup_dir(&app)?;
        crate::modules::backup::service::run_pre_import_backup(&pool, &default_dir, actor)
            .await
            .map_err(|e| e.to_string())?;
    }

    published(
        &pool,
        import::execute_import(&pool, &file_path)
            .await
            .map_err(|e| e.to_string()),
        "importación",
    )
}

#[tauri::command]
pub async fn export_inventory(
    pool: State<'_, DbPool>,
    file_path: String,
) -> Result<ExportSummaryDto, String> {
    export::export_inventory(&pool, &file_path)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn export_inventory_template(file_path: String) -> Result<(), String> {
    export::export_template(&file_path)
        .await
        .map_err(|e| e.to_string())
}
