use serde_json::{json, Value as JsonValue};
use sqlx::PgPool;
use uuid::Uuid;

use crate::modules::audit::{
    actor::declared_actor,
    dto::NewAuditEvent,
    models::{AuditCategory, AuditModule, AuditOutcome},
    repository as audit_repo,
};

use crate::modules::inventory::{
    dto::{
        CreateCategoryDto, CreateProductDto, CreateVariantDto, InventoryValueDto, KardexFilterDto,
        LowStockItemDto, PaginatedResponse, ProductFilterDto, ProductStockStatsDto,
        StockAdjustmentDto, StockAdjustmentMilliDto, StockEntryDto, StockEntryMilliDto,
        StockOutDto, StockOutMilliDto, UpdateCategoryDto, UpdateProductDto, UpdateVariantDto,
    },
    models::{
        Category, MovementReason, MovementType, MovementWithDetails, Product, ProductVariant,
        ProductWithCategory, VariantWithProduct,
    },
    repository,
};

use crate::errors::app_error::AppError;
use crate::types::quantity::{format_qty, QTY_SCALE};

const MAX_STOCK_MOVEMENT_QUANTITY: i32 = 1_000_000;
/// Tope por movimiento en milésimas (1 unidad = 1000).
const MAX_STOCK_MOVEMENT_MILLI: i64 = MAX_STOCK_MOVEMENT_QUANTITY as i64 * QTY_SCALE;
/// Tope de existencias que admite la columna entera heredada (`stock INT`), en milésimas.
const MAX_STOCK_MILLI: i64 = i32::MAX as i64 * QTY_SCALE;

/// Tope de un precio o costo unitario (centésimas): 10.000 millones. Con la cantidad máxima de una venta
/// (1.000.000) el renglón sigue cabiendo en un `BIGINT` y las sumas de reportes no desbordan.
pub const MAX_UNIT_MONEY: i64 = 1_000_000_000_000;
const _: () = assert!(MAX_UNIT_MONEY as i128 * 1_000_000 < i64::MAX as i128);

fn check_unit_money(value: i64, label: &str) -> Result<(), AppError> {
    if value < 0 {
        return Err(AppError::validation(&format!("{label} no puede ser negativo")));
    }
    if value > MAX_UNIT_MONEY {
        return Err(AppError::validation(&format!("{label} excede el máximo permitido")));
    }
    Ok(())
}

/// Una variante que no es «Caja» solo admite cantidades enteras.
fn ensure_quantity_allowed(variant: &ProductVariant, quantity_milli: i64) -> Result<(), AppError> {
    if !variant.fractional && quantity_milli % QTY_SCALE != 0 {
        return Err(AppError::validation(
            "Esta variante no es «Caja»: la cantidad debe ser un número entero",
        ));
    }
    Ok(())
}

fn validate_movement_milli(quantity_milli: i64) -> Result<(), AppError> {
    if !(1..=MAX_STOCK_MOVEMENT_MILLI).contains(&quantity_milli) {
        return Err(AppError::validation(&format!(
            "La cantidad debe ser mayor que cero y no superar {MAX_STOCK_MOVEMENT_QUANTITY}"
        )));
    }
    Ok(())
}

// ============================================================
// CATEGORÍAS
// ============================================================

pub async fn list_categories(pool: &PgPool) -> Result<Vec<Category>, AppError> {
    repository::get_all_categories(pool)
        .await
        .map_err(AppError::from)
}

pub async fn get_category(pool: &PgPool, id: i32) -> Result<Category, AppError> {
    repository::get_category_by_id(pool, id)
        .await
        .map_err(AppError::from)?
        .ok_or_else(|| AppError::not_found("Categoría no encontrada"))
}

pub async fn create_category(pool: &PgPool, dto: CreateCategoryDto) -> Result<Category, AppError> {
    if dto.name.trim().is_empty() {
        return Err(AppError::validation(
            "El nombre de la categoría es obligatorio",
        ));
    }

    repository::create_category(pool, dto)
        .await
        .map_err(|error| {
            if error
                .as_database_error()
                .is_some_and(|database_error| database_error.is_unique_violation())
            {
                AppError::validation("Ya existe una categoría con ese nombre")
            } else {
                AppError::from(error)
            }
        })
}

pub async fn update_category(
    pool: &PgPool,
    id: i32,
    dto: UpdateCategoryDto,
) -> Result<Category, AppError> {
    repository::update_category(pool, id, dto)
        .await
        .map_err(AppError::from)?
        .ok_or_else(|| AppError::not_found("Categoría no encontrada"))
}

// ============================================================
// PRODUCTOS
// ============================================================

pub async fn list_products(
    pool: &PgPool,
    filter: ProductFilterDto,
) -> Result<PaginatedResponse<ProductWithCategory>, AppError> {
    let page = filter.page.unwrap_or(1).max(1);
    let page_size = filter.page_size.unwrap_or(20).clamp(1, 100);

    let (data, total) = repository::get_products(pool, &filter)
        .await
        .map_err(AppError::from)?;

    Ok(PaginatedResponse::new(data, total, page, page_size))
}

pub async fn get_product(pool: &PgPool, id: i32) -> Result<ProductWithCategory, AppError> {
    repository::get_product_by_id(pool, id)
        .await
        .map_err(AppError::from)?
        .ok_or_else(|| AppError::not_found("Producto no encontrado"))
}

pub async fn create_product(pool: &PgPool, dto: CreateProductDto) -> Result<Product, AppError> {
    if dto.name.trim().is_empty() {
        return Err(AppError::validation(
            "El nombre del producto es obligatorio",
        ));
    }

    // Verificar que la categoría existe
    repository::get_category_by_id(pool, dto.category_id)
        .await
        .map_err(AppError::from)?
        .ok_or_else(|| AppError::validation("La categoría especificada no existe"))?;

    repository::create_product(pool, dto)
        .await
        .map_err(AppError::from)
}

pub async fn update_product(
    pool: &PgPool,
    id: i32,
    dto: UpdateProductDto,
) -> Result<Product, AppError> {
    if let Some(ref name) = dto.name {
        if name.trim().is_empty() {
            return Err(AppError::validation(
                "El nombre del producto no puede estar vacío",
            ));
        }
    }

    repository::update_product(pool, id, dto)
        .await
        .map_err(AppError::from)?
        .ok_or_else(|| AppError::not_found("Producto no encontrado"))
}

pub async fn deactivate_product(pool: &PgPool, id: i32) -> Result<Product, AppError> {
    update_product(
        pool,
        id,
        UpdateProductDto {
            category_id: None,
            name: None,
            description: crate::modules::inventory::dto::NullableField::Absent,
            brand: crate::modules::inventory::dto::NullableField::Absent,
            image_url: crate::modules::inventory::dto::NullableField::Absent,
            is_active: Some(false),
        },
    )
    .await
}

// ============================================================
// VARIANTES
// ============================================================

/// Paso mínimo de un importe según la moneda de Ajustes (en centésimas).
/// Con 0 decimales el paso es 100; con 2 decimales, 1.
pub(crate) async fn money_step(pool: &PgPool) -> Result<i64, AppError> {
    let decimals: i16 =
        sqlx::query_scalar("SELECT currency_decimals FROM app_settings WHERE id = 1")
            .fetch_one(pool)
            .await
            .map_err(AppError::from)?;
    Ok(if decimals == 0 { 100 } else { 1 })
}

const FRACTION_LOCK_MESSAGE: &str =
    "Esta variante ya se vendió o tiene stock en fracciones; no se puede volver a unidades enteras.";

pub(crate) fn validate_money_step(value: i64, step: i64, label: &str) -> Result<(), AppError> {
    if value % step != 0 {
        return Err(AppError::validation(&format!(
            "{label} no admite fracciones con la moneda configurada"
        )));
    }
    Ok(())
}

pub async fn list_variants(
    pool: &PgPool,
    product_id: i32,
) -> Result<Vec<ProductVariant>, AppError> {
    repository::get_variants_by_product(pool, product_id)
        .await
        .map_err(AppError::from)
}

pub async fn get_variant(pool: &PgPool, id: i32) -> Result<ProductVariant, AppError> {
    repository::get_variant_by_id(pool, id)
        .await
        .map_err(AppError::from)?
        .ok_or_else(|| AppError::not_found("Variante no encontrada"))
}

/// Busca por código de barras — punto de entrada del módulo de ventas
pub async fn find_by_barcode(pool: &PgPool, barcode: &str) -> Result<VariantWithProduct, AppError> {
    if barcode.trim().is_empty() {
        return Err(AppError::validation(
            "El código de barras no puede estar vacío",
        ));
    }

    repository::get_variant_by_barcode(pool, barcode)
        .await
        .map_err(AppError::from)?
        .ok_or_else(|| {
            AppError::not_found(&format!(
                "Producto no encontrado para el código: {}",
                barcode
            ))
        })
}

/// Búsqueda por texto — para el buscador en ventas
pub async fn search_variants(
    pool: &PgPool,
    query: &str,
) -> Result<Vec<VariantWithProduct>, AppError> {
    if query.trim().len() < 2 {
        return Err(AppError::validation(
            "La búsqueda debe tener al menos 2 caracteres",
        ));
    }

    repository::search_variants(pool, query)
        .await
        .map_err(AppError::from)
}

pub async fn create_variant(
    pool: &PgPool,
    dto: CreateVariantDto,
) -> Result<ProductVariant, AppError> {
    check_unit_money(dto.price, "El precio")?;
    if dto.stock.unwrap_or(0) < 0 || dto.stock_milli.unwrap_or(0) < 0 {
        return Err(AppError::validation(
            "El stock inicial no puede ser negativo",
        ));
    }
    if dto.stock_milli.unwrap_or(0) > MAX_STOCK_MILLI {
        return Err(AppError::validation("El stock inicial excede el máximo permitido"));
    }
    if !dto.fractional.unwrap_or(false) && dto.stock_milli.unwrap_or(0) % QTY_SCALE != 0 {
        return Err(AppError::validation(
            "Esta variante no es «Caja»: el stock inicial debe ser un número entero",
        ));
    }
    check_unit_money(dto.cost.unwrap_or(0), "El costo")?;

    let step = money_step(pool).await?;
    validate_money_step(dto.price, step, "El precio")?;
    validate_money_step(dto.cost.unwrap_or(0), step, "El costo")?;

    // Verificar que el producto existe
    repository::get_product_by_id(pool, dto.product_id)
        .await
        .map_err(AppError::from)?
        .ok_or_else(|| AppError::validation("El producto especificado no existe"))?;

    repository::create_variant(pool, dto).await.map_err(|e| {
        let msg = e.to_string();

        if msg.contains("uq_product_attributes") {
            AppError::validation("Ya existe una variante con esos atributos para este producto")
        } else if msg.contains("product_variants_barcode_key") {
            AppError::validation("El código de barras ya está registrado en otro producto")
        } else if msg.contains("product_variants_sku_key") {
            AppError::validation("El SKU ya está en uso")
        } else if msg.contains("pertenece a una presentación") {
            AppError::validation(
                "Ese código ya pertenece a una presentación (caja, media caja...): usa otro código",
            )
        } else {
            AppError::from(e)
        }
    })
}

pub async fn update_variant(
    pool: &PgPool,
    id: i32,
    dto: UpdateVariantDto,
) -> Result<ProductVariant, AppError> {
    let step = money_step(pool).await?;
    if let Some(price) = dto.price {
        check_unit_money(price, "El precio")?;
        validate_money_step(price, step, "El precio")?;
    }
    if let Some(cost) = dto.cost {
        check_unit_money(cost, "El costo")?;
        validate_money_step(cost, step, "El costo")?;
    }

    // Apagar «Caja» solo si nunca hubo fracciones (existencias, movimientos o ventas).
    if dto.fractional == Some(false) {
        let current = get_variant(pool, id).await?;
        if current.fractional {
            let mut conn = pool.acquire().await.map_err(AppError::from)?;
            let has_fractions = repository::variant_has_fraction_history(&mut conn, id)
                .await
                .map_err(AppError::from)?;
            if has_fractions {
                return Err(AppError::validation(FRACTION_LOCK_MESSAGE));
            }
        }
    }

    let price_changed = dto.price.is_some();
    let variant = repository::update_variant(pool, id, dto)
        .await
        .map_err(|e| {
            if e.to_string().contains("pertenece a una presentación") {
                AppError::validation(
                    "Ese código ya pertenece a una presentación (caja, media caja...): usa otro código",
                )
            } else if e.to_string().contains("no se puede volver a unidades enteras") {
                AppError::validation(FRACTION_LOCK_MESSAGE)
            } else {
                AppError::from(e)
            }
        })?
        .ok_or_else(|| AppError::not_found("Variante no encontrada"))?;

    // Las cajas armadas sobre el precio de la unidad siguen al precio nuevo (las de precio manual no).
    // El precio ya quedó guardado: un fallo aquí no lo presenta como no guardado.
    if price_changed {
        if let Err(error) = crate::modules::presentations::service::recalculate(pool, id, true, None).await {
            tracing::warn!(variante = id, %error, "No se recalcularon las presentaciones");
        }
    }
    Ok(variant)
}

// ============================================================
// MOVIMIENTOS DE STOCK
// ============================================================

/// Evento de stock sobre una variante: `changes = {"stock": {from, to}, "stock_milli": {from, to}}`.
fn stock_event(
    action: &str,
    variant: &ProductVariant,
    stock_before_milli: i64,
    actor: Option<String>,
    summary: String,
    metadata: JsonValue,
) -> NewAuditEvent {
    NewAuditEvent {
        correlation_id: Some(Uuid::new_v4()),
        category: AuditCategory::Business,
        module: AuditModule::Inventory,
        action: action.to_string(),
        outcome: AuditOutcome::Success,
        actor,
        entity_type: Some("variant".to_string()),
        entity_id: Some(variant.id.to_string()),
        summary,
        changes: Some(json!({
            "stock": { "from": stock_before_milli.div_euclid(QTY_SCALE), "to": variant.stock },
            "stock_milli": { "from": stock_before_milli, "to": variant.stock_milli },
        })),
        metadata: Some(metadata),
        error_message: None,
    }
}

/// ¿Esta clave de idempotencia ya se aplicó? Bloquea la variante primero para que
/// dos envíos simultáneos con la misma clave se serialicen: el segundo ve el
/// movimiento del primero. Si la clave existe pero con otros datos, es un error.
async fn replayed_movement(
    tx: &mut sqlx::PgConnection,
    key: uuid::Uuid,
    variant_id: i32,
    quantity_milli: i64,
) -> Result<bool, AppError> {
    repository::lock_variant_stock(tx, variant_id)
        .await
        .map_err(AppError::from)?;
    match repository::find_movement_by_key(tx, key)
        .await
        .map_err(AppError::from)?
    {
        None => Ok(false),
        Some((v, q)) if v == variant_id && q == quantity_milli => Ok(true),
        Some(_) => Err(AppError::validation(
            "Esta operación ya se registró con otros datos. Recarga e inténtalo de nuevo",
        )),
    }
}

/// Entrada de stock y evento de auditoría en una sola transacción.
async fn record_stock_entry(
    pool: &PgPool,
    dto: StockEntryMilliDto,
    movement_type: MovementType,
) -> Result<ProductVariant, AppError> {
    let actor = declared_actor(&dto.created_by);
    let mut dto = dto;
    dto.created_by = actor.clone();
    let quantity_milli = dto.quantity_milli;
    let unit_cost = dto.unit_cost;
    let notes = dto.notes.clone();
    let movement = movement_type.clone();
    let variant_id = dto.variant_id;
    let key = dto.idempotency_key;

    let mut tx = pool.begin().await.map_err(AppError::from)?;

    if let Some(key) = key {
        if replayed_movement(&mut tx, key, variant_id, quantity_milli).await? {
            drop(tx);
            return get_variant(pool, variant_id).await;
        }
    }

    let variant = repository::apply_stock_entry_milli(&mut tx, dto, movement_type)
        .await
        .map_err(AppError::from)?;
    let stock_before_milli = variant.stock_milli - quantity_milli;

    audit_repo::insert_event(
        &mut tx,
        stock_event(
            "stock_in",
            &variant,
            stock_before_milli,
            actor,
            format!(
                "Entrada de stock en variante #{}: {} → {}",
                variant.id,
                format_qty(stock_before_milli),
                format_qty(variant.stock_milli)
            ),
            json!({
                "movement_type": movement,
                "quantity": quantity_milli.div_euclid(QTY_SCALE),
                "quantity_milli": quantity_milli,
                "unit_cost": unit_cost,
                "notes": notes,
                "product_id": variant.product_id,
            }),
        ),
    )
    .await
    .map_err(AppError::from)?;

    tx.commit().await.map_err(AppError::from)?;
    Ok(variant)
}

async fn validate_stock_entry(pool: &PgPool, dto: &StockEntryMilliDto) -> Result<(), AppError> {
    validate_movement_milli(dto.quantity_milli)?;
    if let Some(unit_cost) = dto.unit_cost {
        let decimals: i16 =
            sqlx::query_scalar("SELECT currency_decimals FROM app_settings WHERE id = 1")
                .fetch_one(pool)
                .await
                .map_err(AppError::from)?;
        let step = if decimals == 0 { 100 } else { 1 };
        if unit_cost < 0 || unit_cost % step != 0 {
            return Err(AppError::validation(
                "El costo unitario debe ser no negativo y respetar los decimales de la moneda",
            ));
        }
    }
    Ok(())
}

async fn register_entry_of_type(
    pool: &PgPool,
    dto: StockEntryMilliDto,
    movement_type: MovementType,
) -> Result<ProductVariant, AppError> {
    validate_stock_entry(pool, &dto).await?;

    // Verificar que la variante existe y que admite esa cantidad
    let variant = get_variant(pool, dto.variant_id).await?;
    ensure_quantity_allowed(&variant, dto.quantity_milli)?;

    record_stock_entry(pool, dto, movement_type).await
}

pub async fn register_stock_entry(
    pool: &PgPool,
    dto: StockEntryDto,
) -> Result<ProductVariant, AppError> {
    register_stock_entry_milli(pool, dto.into()).await
}

pub async fn register_stock_entry_milli(
    pool: &PgPool,
    dto: StockEntryMilliDto,
) -> Result<ProductVariant, AppError> {
    register_entry_of_type(pool, dto, MovementType::Purchase).await
}

pub async fn register_initial_stock(
    pool: &PgPool,
    dto: StockEntryDto,
) -> Result<ProductVariant, AppError> {
    register_initial_stock_milli(pool, dto.into()).await
}

pub async fn register_initial_stock_milli(
    pool: &PgPool,
    dto: StockEntryMilliDto,
) -> Result<ProductVariant, AppError> {
    register_entry_of_type(pool, dto, MovementType::InitialStock).await
}

pub async fn register_manual_entry(
    pool: &PgPool,
    dto: StockEntryDto,
) -> Result<ProductVariant, AppError> {
    register_manual_entry_milli(pool, dto.into()).await
}

pub async fn register_manual_entry_milli(
    pool: &PgPool,
    dto: StockEntryMilliDto,
) -> Result<ProductVariant, AppError> {
    register_entry_of_type(pool, dto, MovementType::ManualIn).await
}

pub async fn register_manual_out(
    pool: &PgPool,
    dto: StockOutDto,
) -> Result<ProductVariant, AppError> {
    register_manual_out_milli(pool, dto.into()).await
}

pub async fn register_manual_out_milli(
    pool: &PgPool,
    dto: StockOutMilliDto,
) -> Result<ProductVariant, AppError> {
    validate_movement_milli(dto.quantity_milli)?;

    validate_reason(dto.reason, &dto.notes)?;

    // Reenvío de una salida que ya se aplicó: se resuelve ANTES de validar el
    // stock, porque la salida original ya lo bajó y ahora podría no alcanzar.
    if let Some(key) = dto.idempotency_key {
        let mut conn = pool.acquire().await.map_err(AppError::from)?;
        let found = repository::find_movement_by_key(&mut conn, key)
            .await
            .map_err(AppError::from)?;
        drop(conn);
        if found == Some((dto.variant_id, dto.quantity_milli)) {
            return get_variant(pool, dto.variant_id).await;
        }
    }

    let variant = get_variant(pool, dto.variant_id).await?;
    ensure_quantity_allowed(&variant, dto.quantity_milli)?;

    // Validación anticipada antes de ir a la DB
    if variant.stock_milli < dto.quantity_milli && !variant.allow_negative {
        return Err(AppError::validation(&format!(
            "Stock insuficiente. Disponible: {}, solicitado: {}",
            format_qty(variant.stock_milli),
            format_qty(dto.quantity_milli)
        )));
    }

    // ========================================================
    // TRANSACCIÓN
    // ========================================================
    //
    // apply_stock_out ahora recibe &mut PgConnection y NO
    // crea/committea su propia transacción.
    //
    // Por eso este servicio debe abrirla.
    //

    let actor = declared_actor(&dto.created_by);
    let mut dto = dto;
    dto.created_by = actor.clone();
    let quantity_milli = dto.quantity_milli;
    let reason = dto.reason;
    let notes = dto.notes.clone();

    let mut tx = pool.begin().await.map_err(AppError::from)?;

    if let Some(key) = dto.idempotency_key {
        if replayed_movement(&mut tx, key, dto.variant_id, quantity_milli).await? {
            drop(tx);
            return get_variant(pool, dto.variant_id).await;
        }
    }

    let dto = StockOutMilliDto {
        unit_cost: None,
        ..dto
    };
    let updated_variant = repository::apply_stock_out_milli(&mut tx, dto, MovementType::ManualOut)
        .await
        .map_err(AppError::from)?;

    let stock_before_milli = updated_variant.stock_milli + quantity_milli;

    audit_repo::insert_event(
        &mut tx,
        stock_event(
            "stock_out",
            &updated_variant,
            stock_before_milli,
            actor,
            format!(
                "Salida de stock en variante #{}: {} → {}",
                updated_variant.id,
                format_qty(stock_before_milli),
                format_qty(updated_variant.stock_milli)
            ),
            json!({
                "movement_type": MovementType::ManualOut,
                "quantity": quantity_milli.div_euclid(QTY_SCALE),
                "quantity_milli": quantity_milli,
                "reason": reason,
                "notes": notes,
                "product_id": updated_variant.product_id,
            }),
        ),
    )
    .await
    .map_err(AppError::from)?;

    tx.commit().await.map_err(AppError::from)?;

    Ok(updated_variant)
}

pub async fn adjust_stock(
    pool: &PgPool,
    dto: StockAdjustmentDto,
) -> Result<ProductVariant, AppError> {
    adjust_stock_milli(pool, dto.into()).await
}

pub async fn adjust_stock_milli(
    pool: &PgPool,
    dto: StockAdjustmentMilliDto,
) -> Result<ProductVariant, AppError> {
    if dto.actual_stock_milli < 0 {
        return Err(AppError::validation("El stock real no puede ser negativo"));
    }
    if dto.actual_stock_milli > MAX_STOCK_MILLI {
        return Err(AppError::validation("El stock real excede el máximo permitido"));
    }

    let variant = get_variant(pool, dto.variant_id).await?;
    ensure_quantity_allowed(&variant, dto.actual_stock_milli)?;

    if dto.actual_stock_milli == variant.stock_milli {
        return Ok(variant);
    }

    validate_reason(dto.reason, &dto.notes)?;

    if dto.actual_stock_milli > variant.stock_milli
        && !matches!(
            dto.reason,
            Some(MovementReason::CountCorrection | MovementReason::Other)
        )
    {
        return Err(AppError::validation(
            "El conteo es mayor al stock actual: usa «Corrección de conteo» u «Otro»",
        ));
    }

    let actor = declared_actor(&dto.created_by);
    let mut dto = dto;
    dto.created_by = actor.clone();
    let reason = dto.reason;
    let notes = dto.notes.clone();

    let mut tx = pool.begin().await.map_err(AppError::from)?;

    // Stock "antes" leído dentro de la transacción, con lock.
    let stock_before_milli = repository::lock_variant_stock_milli(&mut tx, dto.variant_id)
        .await
        .map_err(AppError::from)?;
    let updated = repository::apply_stock_adjustment_milli(&mut tx, dto)
        .await
        .map_err(AppError::from)?;

    if stock_before_milli != updated.stock_milli {
        audit_repo::insert_event(
            &mut tx,
            stock_event(
                "stock_adjust",
                &updated,
                stock_before_milli,
                actor,
                format!(
                    "Ajuste de stock en variante #{}: {} → {}",
                    updated.id,
                    format_qty(stock_before_milli),
                    format_qty(updated.stock_milli)
                ),
                json!({
                    "movement_type": MovementType::Adjustment,
                    "difference": (updated.stock_milli - stock_before_milli).div_euclid(QTY_SCALE),
                    "difference_milli": updated.stock_milli - stock_before_milli,
                    "reason": reason,
                    "notes": notes,
                    "product_id": updated.product_id,
                }),
            ),
        )
        .await
        .map_err(AppError::from)?;
    }

    tx.commit().await.map_err(AppError::from)?;
    Ok(updated)
}

fn validate_reason(reason: Option<MovementReason>, notes: &Option<String>) -> Result<(), AppError> {
    match reason {
        None => Err(AppError::validation(
            "Debes indicar el motivo del movimiento",
        )),
        Some(MovementReason::Other) => {
            let has_notes = notes
                .as_deref()
                .map(|note| !note.trim().is_empty())
                .unwrap_or(false);
            if has_notes {
                Ok(())
            } else {
                Err(AppError::validation(
                    "Si el motivo es «Otro», escribe una nota que lo explique",
                ))
            }
        }
        Some(_) => Ok(()),
    }
}

// ============================================================
// KARDEX
// ============================================================

pub async fn get_kardex(
    pool: &PgPool,
    filter: KardexFilterDto,
) -> Result<PaginatedResponse<MovementWithDetails>, AppError> {
    let page = filter.page.unwrap_or(1).max(1);
    let page_size = filter.page_size.unwrap_or(50).clamp(1, 200);

    let (data, total) = repository::get_kardex(pool, &filter)
        .await
        .map_err(AppError::from)?;

    Ok(PaginatedResponse::new(data, total, page, page_size))
}

// ============================================================
// ALERTAS
// ============================================================

pub async fn get_low_stock(pool: &PgPool) -> Result<Vec<LowStockItemDto>, AppError> {
    repository::get_low_stock_items(pool)
        .await
        .map_err(AppError::from)
}

pub async fn get_inventory_value(pool: &PgPool) -> Result<InventoryValueDto, AppError> {
    repository::get_inventory_value(pool)
        .await
        .map_err(AppError::from)
}

pub async fn get_product_stock_stats(
    pool: &PgPool,
    product_ids: Vec<i32>,
) -> Result<Vec<ProductStockStatsDto>, AppError> {
    if product_ids.is_empty() {
        return Ok(Vec::new());
    }

    repository::get_product_stock_stats(pool, &product_ids)
        .await
        .map_err(AppError::from)
}

pub async fn generate_internal_barcode(pool: &PgPool) -> Result<String, AppError> {
    for _ in 0..5 {
        let sequence = repository::next_barcode_seq(pool)
            .await
            .map_err(AppError::from)?;
        let barcode = super::barcode::internal_ean13(sequence)
            .ok_or_else(|| AppError::validation("Se agotó la secuencia de códigos internos"))?;
        if !repository::barcode_exists(pool, &barcode)
            .await
            .map_err(AppError::from)?
        {
            return Ok(barcode);
        }
    }
    Err(AppError::validation(
        "No se pudo generar un código único, intenta de nuevo",
    ))
}

pub async fn print_variant_labels(
    pool: &PgPool,
    variant_id: i32,
    copies: u32,
) -> Result<(), AppError> {
    let data = repository::get_label_data(pool, variant_id)
        .await
        .map_err(AppError::from)?
        .ok_or_else(|| AppError::not_found("Variante no encontrada"))?;

    let bytes =
        super::label::build_labels(&data, copies).map_err(|error| AppError::validation(&error))?;

    crate::printing::print_raw(pool, &bytes)
        .await
        .map_err(|error| AppError::internal(&error))
}
