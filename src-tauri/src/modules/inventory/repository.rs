use serde_json::{json, Map, Value as JsonValue};
use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

use crate::modules::audit::{
    changes::changed_fields,
    dto::NewAuditEvent,
    models::{AuditCategory, AuditModule, AuditOutcome},
    repository as audit_repo,
};

/// Campos de fila que no representan cambios de negocio.
const AUDIT_IGNORED_FIELDS: [&str; 3] = ["id", "created_at", "updated_at"];

/// Construye eventos de catálogo de inventario sin actor mientras no exista login.
fn inventory_event(
    action: &str,
    entity_type: &str,
    entity_id: i32,
    summary: String,
    changes: Option<JsonValue>,
    metadata: Option<JsonValue>,
) -> NewAuditEvent {
    NewAuditEvent {
        correlation_id: Some(Uuid::new_v4()),
        category: AuditCategory::Business,
        module: AuditModule::Inventory,
        action: action.to_string(),
        outcome: AuditOutcome::Success,
        actor: None,
        entity_type: Some(entity_type.to_string()),
        entity_id: Some(entity_id.to_string()),
        summary,
        changes,
        metadata,
        error_message: None,
    }
}

fn field_list(changes: &Map<String, JsonValue>) -> String {
    changes
        .keys()
        .map(String::as_str)
        .collect::<Vec<_>>()
        .join(", ")
}

use crate::modules::inventory::{
    dto::{
        CreateCategoryDto, CreateProductDto, CreateVariantDto, ExportVariantRow, InventoryValueDto,
        KardexFilterDto, LabelData, LowStockItemDto, NullableField, ProductFilterDto,
        ProductSortBy, ProductStockStatsDto, SortDir, StockAdjustmentDto, StockAdjustmentMilliDto,
        StockEntryDto, StockEntryMilliDto, StockOutDto, StockOutMilliDto, UpdateCategoryDto,
        UpdateProductDto, UpdateVariantDto,
    },
    models::{
        Category, MovementType, MovementWithDetails, Product, ProductVariant,
        ProductWithCategory, VariantWithProduct,
    },
};
use crate::types::quantity::QTY_SCALE;

fn update_string(field: NullableField<String>) -> (bool, Option<String>) {
    let (provided, value) = field.into_update_value();
    (
        provided,
        value.and_then(|value| {
            let value = value.trim();
            (!value.is_empty()).then(|| value.to_string())
        }),
    )
}

pub const ACTIVE_INVENTORY_VARIANTS_CTE: &str = r#"
    WITH active_inventory_variants AS (
        SELECT
            v.id AS variant_id,
            v.product_id,
            p.category_id,
            v.stock,
            v.stock_milli,
            v.cost,
            v.price
        FROM product_variants v
        JOIN products p ON p.id = v.product_id
        WHERE v.is_active = TRUE
          AND p.is_active = TRUE
    )
"#;

#[derive(sqlx::FromRow)]
struct InventoryValueRow {
    value_at_cost: i64,
    potential_sale_value: i64,
    variants_without_cost: i64,
    negative_stock_variants: i64,
    variants_valued: i64,
}

// ============================================================
// CATEGORÍAS
// ============================================================

pub async fn get_all_categories(pool: &PgPool) -> Result<Vec<Category>, sqlx::Error> {
    sqlx::query_as!(
        Category,
        "SELECT * FROM categories WHERE is_active = TRUE ORDER BY name ASC"
    )
    .fetch_all(pool)
    .await
}

pub async fn get_category_by_id(pool: &PgPool, id: i32) -> Result<Option<Category>, sqlx::Error> {
    sqlx::query_as!(Category, "SELECT * FROM categories WHERE id = $1", id)
        .fetch_optional(pool)
        .await
}

pub async fn create_category(
    pool: &PgPool,
    dto: CreateCategoryDto,
) -> Result<Category, sqlx::Error> {
    let mut tx = pool.begin().await?;

    let category = sqlx::query_as!(
        Category,
        "INSERT INTO categories (name, description)
         VALUES ($1, $2)
         RETURNING *",
        dto.name,
        dto.description
    )
    .fetch_one(&mut *tx)
    .await?;

    audit_repo::insert_event(
        &mut tx,
        inventory_event(
            "create",
            "category",
            category.id,
            format!("Categoría #{} creada: {}", category.id, category.name),
            None,
            Some(json!({
                "name": category.name,
                "description": category.description,
            })),
        ),
    )
    .await?;

    tx.commit().await?;
    Ok(category)
}

pub async fn update_category(
    pool: &PgPool,
    id: i32,
    dto: UpdateCategoryDto,
) -> Result<Option<Category>, sqlx::Error> {
    let mut tx = pool.begin().await?;

    let before = sqlx::query_as!(
        Category,
        "SELECT * FROM categories WHERE id = $1 FOR UPDATE",
        id
    )
    .fetch_optional(&mut *tx)
    .await?;

    let Some(before) = before else {
        return Ok(None);
    };

    let after = sqlx::query_as!(
        Category,
        "UPDATE categories
         SET name        = COALESCE($1, name),
             description = COALESCE($2, description),
             is_active   = COALESCE($3, is_active)
         WHERE id = $4
         RETURNING *",
        dto.name,
        dto.description,
        dto.is_active,
        id
    )
    .fetch_one(&mut *tx)
    .await?;

    let changes = changed_fields(&before, &after, &AUDIT_IGNORED_FIELDS);
    if !changes.is_empty() {
        let summary = format!(
            "Categoría #{} actualizada: {}",
            after.id,
            field_list(&changes)
        );
        audit_repo::insert_event(
            &mut tx,
            inventory_event(
                "update",
                "category",
                after.id,
                summary,
                Some(JsonValue::Object(changes)),
                None,
            ),
        )
        .await?;
    }

    tx.commit().await?;
    Ok(Some(after))
}

// ============================================================
// PRODUCTOS
// ============================================================

pub async fn get_products(
    pool: &PgPool,
    filter: &ProductFilterDto,
) -> Result<(Vec<ProductWithCategory>, i64), sqlx::Error> {
    let page = filter.page.unwrap_or(1).max(1);
    let page_size = filter.page_size.unwrap_or(20).clamp(1, 100);
    let offset = (page - 1) * page_size;
    let search = filter.search.as_deref().map(|s| format!("%{}%", s));
    let is_active = filter.is_active;
    let stock_status = filter.stock_status.map(|status| status.as_str());
    let without_supplier = filter.without_supplier.unwrap_or(false);
    let sort_by = filter.sort_by.unwrap_or(ProductSortBy::Name).as_str();
    let sort_dir = filter.sort_dir.unwrap_or(SortDir::Asc).as_str();

    let rows = sqlx::query_as::<_, ProductWithCategory>(
        r#"SELECT
               p.id, p.category_id, c.name AS category_name,
               p.name, p.description, p.brand, p.image_url,
               p.is_active, p.created_at, p.updated_at
           FROM products p
           JOIN categories c ON c.id = p.category_id
           WHERE ($1::BOOL IS NULL OR p.is_active = $1)
             AND ($2::INT  IS NULL OR p.category_id = $2)
             AND ($3::TEXT IS NULL
                  OR translate(lower(p.name), 'áéíóúü', 'aeiouu') LIKE translate(lower($3), 'áéíóúü', 'aeiouu')
                  OR translate(lower(p.brand), 'áéíóúü', 'aeiouu') LIKE translate(lower($3), 'áéíóúü', 'aeiouu')
                  OR EXISTS (
                      SELECT 1 FROM product_variants v
                      WHERE v.product_id = p.id
                        AND (v.sku ILIKE $3 OR v.barcode ILIKE $3)
                  ))
             AND ($4::BOOL IS NULL OR EXISTS (
                      SELECT 1 FROM product_variants v
                      WHERE v.product_id = p.id
                        AND v.is_active = $4
                  ))
             AND ($5::TEXT IS NULL OR EXISTS (
                      SELECT 1 FROM product_variants v
                      WHERE v.product_id = p.id
                        AND v.is_active = TRUE
                        AND CASE $5::TEXT
                              WHEN 'out_of_stock' THEN v.stock_milli <= 0
                              WHEN 'low' THEN (v.stock_milli > 0
                                               AND v.stock_milli <= v.stock_min::BIGINT * 1000)
                              WHEN 'ok' THEN v.stock_milli > v.stock_min::BIGINT * 1000
                              ELSE FALSE
                            END
                  ))
             AND (NOT $10::BOOL OR EXISTS (
                      SELECT 1 FROM product_variants v
                      WHERE v.product_id = p.id
                        AND v.is_active = TRUE
                        AND NOT EXISTS (
                            SELECT 1 FROM supplier_variants sv
                            JOIN suppliers s ON s.id = sv.supplier_id AND s.is_active
                            WHERE sv.variant_id = v.id)
                  ))
           ORDER BY
               CASE WHEN $6::TEXT = 'name'       AND $7::TEXT = 'asc'  THEN p.name       END ASC,
               CASE WHEN $6::TEXT = 'name'       AND $7::TEXT = 'desc' THEN p.name       END DESC,
               CASE WHEN $6::TEXT = 'brand'      AND $7::TEXT = 'asc'  THEN p.brand      END ASC,
               CASE WHEN $6::TEXT = 'brand'      AND $7::TEXT = 'desc' THEN p.brand      END DESC,
               CASE WHEN $6::TEXT = 'category'   AND $7::TEXT = 'asc'  THEN c.name       END ASC,
               CASE WHEN $6::TEXT = 'category'   AND $7::TEXT = 'desc' THEN c.name       END DESC,
               CASE WHEN $6::TEXT = 'created_at' AND $7::TEXT = 'asc'  THEN p.created_at END ASC,
               CASE WHEN $6::TEXT = 'created_at' AND $7::TEXT = 'desc' THEN p.created_at END DESC,
               p.id ASC
           LIMIT $8 OFFSET $9"#,
    )
    .bind(is_active)
    .bind(filter.category_id)
    .bind(search.clone())
    .bind(filter.variant_is_active)
    .bind(stock_status)
    .bind(sort_by)
    .bind(sort_dir)
    .bind(page_size)
    .bind(offset)
    .bind(without_supplier)
    .fetch_all(pool)
    .await?;

    let total: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM products p
         WHERE ($1::BOOL IS NULL OR p.is_active = $1)
           AND ($2::INT  IS NULL OR p.category_id = $2)
           AND ($3::TEXT IS NULL
                OR translate(lower(p.name), 'áéíóúü', 'aeiouu') LIKE translate(lower($3), 'áéíóúü', 'aeiouu')
                OR translate(lower(p.brand), 'áéíóúü', 'aeiouu') LIKE translate(lower($3), 'áéíóúü', 'aeiouu')
                OR EXISTS (
                    SELECT 1 FROM product_variants v
                    WHERE v.product_id = p.id
                      AND (v.sku ILIKE $3 OR v.barcode ILIKE $3)
                ))
           AND ($4::BOOL IS NULL OR EXISTS (
                    SELECT 1 FROM product_variants v
                    WHERE v.product_id = p.id
                      AND v.is_active = $4
                ))
           AND ($5::TEXT IS NULL OR EXISTS (
                    SELECT 1 FROM product_variants v
                    WHERE v.product_id = p.id
                      AND v.is_active = TRUE
                      AND CASE $5::TEXT
                            WHEN 'out_of_stock' THEN v.stock_milli <= 0
                            WHEN 'low' THEN (v.stock_milli > 0
                                             AND v.stock_milli <= v.stock_min::BIGINT * 1000)
                            WHEN 'ok' THEN v.stock_milli > v.stock_min::BIGINT * 1000
                            ELSE FALSE
                          END
                ))
           AND (NOT $6::BOOL OR EXISTS (
                    SELECT 1 FROM product_variants v
                    WHERE v.product_id = p.id
                      AND v.is_active = TRUE
                      AND NOT EXISTS (
                          SELECT 1 FROM supplier_variants sv
                          JOIN suppliers s ON s.id = sv.supplier_id AND s.is_active
                          WHERE sv.variant_id = v.id)
                ))",
    )
    .bind(is_active)
    .bind(filter.category_id)
    .bind(search)
    .bind(filter.variant_is_active)
    .bind(stock_status)
    .bind(without_supplier)
    .fetch_one(pool)
    .await?;

    Ok((rows, total))
}

pub async fn get_product_by_id(
    pool: &PgPool,
    id: i32,
) -> Result<Option<ProductWithCategory>, sqlx::Error> {
    sqlx::query_as!(
        ProductWithCategory,
        r#"SELECT
               p.id, p.category_id, c.name AS category_name,
               p.name, p.description, p.brand, p.image_url,
               p.is_active, p.created_at, p.updated_at
           FROM products p
           JOIN categories c ON c.id = p.category_id
           WHERE p.id = $1"#,
        id
    )
    .fetch_optional(pool)
    .await
}

pub async fn create_product(pool: &PgPool, dto: CreateProductDto) -> Result<Product, sqlx::Error> {
    let mut tx = pool.begin().await?;

    let product = sqlx::query_as!(
        Product,
        "INSERT INTO products (category_id, name, description, brand, image_url)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING *",
        dto.category_id,
        dto.name,
        dto.description,
        dto.brand,
        dto.image_url
    )
    .fetch_one(&mut *tx)
    .await?;

    audit_repo::insert_event(
        &mut tx,
        inventory_event(
            "create",
            "product",
            product.id,
            format!("Producto #{} creado: {}", product.id, product.name),
            None,
            Some(json!({
                "category_id": product.category_id,
                "name": product.name,
                "brand": product.brand,
            })),
        ),
    )
    .await?;

    tx.commit().await?;
    Ok(product)
}

pub async fn update_product(
    pool: &PgPool,
    id: i32,
    dto: UpdateProductDto,
) -> Result<Option<Product>, sqlx::Error> {
    let mut tx = pool.begin().await?;

    let before = sqlx::query_as!(
        Product,
        "SELECT * FROM products WHERE id = $1 FOR UPDATE",
        id
    )
    .fetch_optional(&mut *tx)
    .await?;

    let Some(before) = before else {
        return Ok(None);
    };

    let (description_set, description) = update_string(dto.description);
    let (brand_set, brand) = update_string(dto.brand);
    let (image_url_set, image_url) = update_string(dto.image_url);
    let after = sqlx::query_as::<_, Product>(
        "UPDATE products
         SET category_id = COALESCE($1, category_id),
             name        = COALESCE($2, name),
             description = CASE WHEN $3 THEN $4 ELSE description END,
             brand       = CASE WHEN $5 THEN $6 ELSE brand END,
             image_url   = CASE WHEN $7 THEN $8 ELSE image_url END,
             is_active   = COALESCE($9, is_active)
         WHERE id = $10
         RETURNING *",
    )
    .bind(dto.category_id)
    .bind(dto.name)
    .bind(description_set)
    .bind(description)
    .bind(brand_set)
    .bind(brand)
    .bind(image_url_set)
    .bind(image_url)
    .bind(dto.is_active)
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;

    let changes = changed_fields(&before, &after, &AUDIT_IGNORED_FIELDS);
    if !changes.is_empty() {
        let summary = format!(
            "Producto #{} actualizado: {}",
            after.id,
            field_list(&changes)
        );
        audit_repo::insert_event(
            &mut tx,
            inventory_event(
                "update",
                "product",
                after.id,
                summary,
                Some(JsonValue::Object(changes)),
                None,
            ),
        )
        .await?;
    }

    tx.commit().await?;
    Ok(Some(after))
}

// ============================================================
// VARIANTES
// ============================================================

pub async fn get_variants_by_product(
    pool: &PgPool,
    product_id: i32,
) -> Result<Vec<ProductVariant>, sqlx::Error> {
    sqlx::query_as::<_, ProductVariant>(
        "SELECT * FROM product_variants WHERE product_id = $1 ORDER BY id ASC",
    )
    .bind(product_id)
    .fetch_all(pool)
    .await
}

pub async fn get_variant_by_id(
    pool: &PgPool,
    id: i32,
) -> Result<Option<ProductVariant>, sqlx::Error> {
    sqlx::query_as::<_, ProductVariant>("SELECT * FROM product_variants WHERE id = $1")
        .bind(id)
        .fetch_optional(pool)
        .await
}

/// Busca variante por código de barras — usado en ventas al escanear
pub async fn get_variant_by_barcode(
    pool: &PgPool,
    barcode: &str,
) -> Result<Option<VariantWithProduct>, sqlx::Error> {
    sqlx::query_as!(
        VariantWithProduct,
        r#"SELECT
               v.id, v.product_id, v.attributes, v.sku, v.barcode,
               v.price, v.cost, v.stock, v.stock_min, v.allow_negative,
               v.is_active,
               p.name AS product_name, p.brand, p.image_url,
               p.category_id, c.name AS category_name
           FROM product_variants v
           JOIN products   p ON p.id = v.product_id
           JOIN categories c ON c.id = p.category_id
           WHERE v.barcode = $1 AND v.is_active = TRUE AND p.is_active = TRUE"#,
        barcode
    )
    .fetch_optional(pool)
    .await
}

pub async fn get_label_data(
    pool: &PgPool,
    variant_id: i32,
) -> Result<Option<LabelData>, sqlx::Error> {
    sqlx::query_as::<_, LabelData>(
        r#"SELECT
               p.name AS product_name,
               v.attributes,
               v.barcode,
               v.price,
               s.currency_decimals
           FROM product_variants v
           JOIN products p ON p.id = v.product_id
           CROSS JOIN app_settings s
           WHERE v.id = $1"#,
    )
    .bind(variant_id)
    .fetch_optional(pool)
    .await
}

/// Busca variantes por texto — usado en ventas cuando no hay barcode
pub async fn search_variants(
    pool: &PgPool,
    query: &str,
) -> Result<Vec<VariantWithProduct>, sqlx::Error> {
    let pattern = format!("%{}%", query);

    sqlx::query_as!(
        VariantWithProduct,
        r#"SELECT
               v.id, v.product_id, v.attributes, v.sku, v.barcode,
               v.price, v.cost, v.stock, v.stock_min, v.allow_negative,
               v.is_active,
               p.name AS product_name, p.brand, p.image_url,
               p.category_id, c.name AS category_name
           FROM product_variants v
           JOIN products   p ON p.id = v.product_id
           JOIN categories c ON c.id = p.category_id
           WHERE v.is_active = TRUE AND p.is_active = TRUE
             AND (p.name ILIKE $1 OR p.brand ILIKE $1 OR v.sku ILIKE $1 OR v.barcode ILIKE $1)
           ORDER BY p.name ASC
           LIMIT 20"#,
        pattern
    )
    .fetch_all(pool)
    .await
}

pub async fn create_variant(
    pool: &PgPool,
    dto: CreateVariantDto,
) -> Result<ProductVariant, sqlx::Error> {
    let mut tx = pool.begin().await?;

    let cost = dto.cost.unwrap_or(0);
    // Stock inicial en milésimas: `stock_milli` manda; si no, `stock` × 1000.
    let initial_stock_milli = dto
        .stock_milli
        .unwrap_or_else(|| i64::from(dto.stock.unwrap_or(0)) * QTY_SCALE);

    let mut variant = sqlx::query_as::<_, ProductVariant>(
        "INSERT INTO product_variants
             (product_id, attributes, sku, barcode, price, cost, stock, stock_milli, stock_min,
              allow_negative, fractional)
         VALUES ($1, $2, $3, $4, $5, $6, 0, 0, $7, $8, $9)
         RETURNING *",
    )
    .bind(dto.product_id)
    .bind(dto.attributes)
    .bind(dto.sku.as_deref().map(str::trim).filter(|s| !s.is_empty()))
    .bind(dto.barcode.as_deref().map(str::trim).filter(|s| !s.is_empty()))
    .bind(dto.price)
    .bind(cost)
    .bind(dto.stock_min.unwrap_or(0))
    .bind(dto.allow_negative.unwrap_or(true))
    .bind(dto.fractional.unwrap_or(false))
    .fetch_one(&mut *tx)
    .await?;

    // Sin SKU escrito, el sistema lo asigna (SKU-00012; si ya existe, SKU-00012-1).
    if variant.sku.is_none() {
        let generated: String = sqlx::query_scalar(
            "UPDATE product_variants v
             SET sku = CASE
                 WHEN EXISTS (SELECT 1 FROM product_variants o
                              WHERE o.id <> v.id
                                AND 'SKU-' || lpad(v.id::text, 5, '0')
                                    IN (btrim(o.sku, E' \\t\\r\\n'), btrim(o.barcode, E' \\t\\r\\n')))
                 THEN 'SKU-' || lpad(v.id::text, 5, '0') || '-1'
                 ELSE 'SKU-' || lpad(v.id::text, 5, '0')
             END
             WHERE v.id = $1
             RETURNING v.sku",
        )
        .bind(variant.id)
        .fetch_one(&mut *tx)
        .await?;
        variant.sku = Some(generated);
    }

    if initial_stock_milli > 0 {
        variant = sqlx::query_as::<_, ProductVariant>(
            "UPDATE product_variants SET stock_milli = $1 WHERE id = $2 RETURNING *",
        )
        .bind(initial_stock_milli)
        .bind(variant.id)
        .fetch_one(&mut *tx)
        .await?;

        sqlx::query(
            "INSERT INTO inventory_movements
                 (variant_id, movement_type, quantity_milli, stock_before_milli,
                  stock_after_milli, unit_cost, notes, created_by)
             VALUES ($1, 'initial_stock', $2, 0, $2, $3, $4, 'system')",
        )
        .bind(variant.id)
        .bind(initial_stock_milli)
        .bind(cost)
        .bind("Stock inicial al crear la variante")
        .execute(&mut *tx)
        .await?;
    }

    audit_repo::insert_event(
        &mut tx,
        inventory_event(
            "create",
            "variant",
            variant.id,
            format!(
                "Variante #{} creada (producto #{})",
                variant.id, variant.product_id
            ),
            None,
            Some(json!({
                "product_id": variant.product_id,
                "attributes": variant.attributes,
                "sku": variant.sku,
                "barcode": variant.barcode,
                "price": variant.price,
                "cost": variant.cost,
                "stock": variant.stock,
                "stock_milli": variant.stock_milli,
                "stock_min": variant.stock_min,
                "allow_negative": variant.allow_negative,
                "fractional": variant.fractional,
            })),
        ),
    )
    .await?;

    tx.commit().await?;
    Ok(variant)
}

/// Campos de la variante que se auditan: los que `update_variant` puede
/// modificar. `stock` no entra (su historial es `inventory_movements`) ni
/// los timestamps. Devuelve solo los campos que cambiaron, como
/// `{"campo": {"from": .., "to": ..}}`; vacío si no cambió nada.
fn variant_changes(before: &ProductVariant, after: &ProductVariant) -> Map<String, JsonValue> {
    let mut changes = Map::new();
    let mut track = |field: &str, from: JsonValue, to: JsonValue| {
        if from != to {
            changes.insert(field.to_string(), json!({ "from": from, "to": to }));
        }
    };

    track(
        "attributes",
        before.attributes.clone(),
        after.attributes.clone(),
    );
    track("sku", json!(before.sku), json!(after.sku));
    track("barcode", json!(before.barcode), json!(after.barcode));
    track("price", json!(before.price), json!(after.price));
    track("cost", json!(before.cost), json!(after.cost));
    track("stock_min", json!(before.stock_min), json!(after.stock_min));
    track(
        "allow_negative",
        json!(before.allow_negative),
        json!(after.allow_negative),
    );
    track("is_active", json!(before.is_active), json!(after.is_active));
    track("fractional", json!(before.fractional), json!(after.fractional));

    changes
}

/// Actualiza la variante. Lee la fila con lock, aplica el UPDATE, compara
/// antes/después y, si algo cambió, registra el evento de auditoría en la
/// misma transacción. Si el evento falla, el cambio no se confirma.
pub async fn update_variant(
    pool: &PgPool,
    id: i32,
    dto: UpdateVariantDto,
) -> Result<Option<ProductVariant>, sqlx::Error> {
    let mut tx = pool.begin().await?;

    let before = sqlx::query_as::<_, ProductVariant>(
        "SELECT * FROM product_variants WHERE id = $1 FOR UPDATE",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;

    let Some(before) = before else {
        return Ok(None);
    };

    let (sku_set, sku) = update_string(dto.sku);
    let (barcode_set, barcode) = update_string(dto.barcode);
    let after = sqlx::query_as::<_, ProductVariant>(
        "UPDATE product_variants
         SET attributes     = COALESCE($1, attributes),
             sku            = CASE WHEN $2 THEN $3 ELSE sku END,
             barcode        = CASE WHEN $4 THEN $5 ELSE barcode END,
             price          = COALESCE($6, price),
             cost           = COALESCE($7, cost),
             stock_min      = COALESCE($8, stock_min),
             allow_negative = COALESCE($9, allow_negative),
             is_active      = COALESCE($10, is_active),
             fractional     = COALESCE($11, fractional)
         WHERE id = $12
         RETURNING *",
    )
    .bind(dto.attributes)
    .bind(sku_set)
    .bind(sku)
    .bind(barcode_set)
    .bind(barcode)
    .bind(dto.price)
    .bind(dto.cost)
    .bind(dto.stock_min)
    .bind(dto.allow_negative)
    .bind(dto.is_active)
    .bind(dto.fractional)
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;

    let changes = variant_changes(&before, &after);
    if !changes.is_empty() {
        let fields = changes
            .keys()
            .map(String::as_str)
            .collect::<Vec<_>>()
            .join(", ");

        audit_repo::insert_event(
            &mut tx,
            NewAuditEvent {
                correlation_id: Some(Uuid::new_v4()),
                category: AuditCategory::Business,
                module: AuditModule::Inventory,
                action: "update".to_string(),
                outcome: AuditOutcome::Success,
                actor: None,
                entity_type: Some("variant".to_string()),
                entity_id: Some(after.id.to_string()),
                summary: format!("Variante #{} actualizada: {}", after.id, fields),
                changes: Some(JsonValue::Object(changes)),
                metadata: Some(json!({ "product_id": after.product_id })),
                error_message: None,
            },
        )
        .await?;
    }

    tx.commit().await?;

    Ok(Some(after))
}

// ============================================================
// STOCK — operaciones atómicas con movimiento incluido
// ============================================================

/// ¿Cabe `stock_milli` en la columna entera heredada (`stock INT` = piso de las existencias)?
fn fits_legacy_stock(stock_milli: i64) -> bool {
    let units = stock_milli.div_euclid(QTY_SCALE);
    units >= i64::from(i32::MIN) && units <= i64::from(i32::MAX)
}

/// Aplica entrada de stock y registra movimiento usando la
/// conexión/transacción del llamador. NO abre ni hace COMMIT.
/// Cantidad entera: se convierte a milésimas (× 1000).
pub async fn apply_stock_entry(
    conn: &mut PgConnection,
    dto: StockEntryDto,
    movement_type: MovementType,
) -> Result<ProductVariant, sqlx::Error> {
    apply_stock_entry_milli(conn, dto.into(), movement_type).await
}

/// Entrada de stock con la cantidad en milésimas (1 unidad = 1000).
pub async fn apply_stock_entry_milli(
    conn: &mut PgConnection,
    dto: StockEntryMilliDto,
    movement_type: MovementType,
) -> Result<ProductVariant, sqlx::Error> {
    // 1. Leer stock actual con lock para evitar race conditions
    let stock_before = sqlx::query_scalar::<_, i64>(
        "SELECT stock_milli FROM product_variants WHERE id = $1 FOR UPDATE",
    )
    .bind(dto.variant_id)
    .fetch_one(&mut *conn)
    .await?;

    let stock_after = stock_before
        .checked_add(dto.quantity_milli)
        .filter(|after| fits_legacy_stock(*after))
        .ok_or_else(|| sqlx::Error::Protocol("stock overflow on stock entry".into()))?;

    // 2. Actualizar stock (el trigger deriva la columna entera heredada)
    let variant = sqlx::query_as::<_, ProductVariant>(
        "UPDATE product_variants SET stock_milli = $1 WHERE id = $2 RETURNING *",
    )
    .bind(stock_after)
    .bind(dto.variant_id)
    .fetch_one(&mut *conn)
    .await?;

    // 3. Registrar movimiento
    sqlx::query(
        "INSERT INTO inventory_movements
             (variant_id, movement_type, quantity_milli, stock_before_milli, stock_after_milli,
              unit_cost, notes, created_by, idempotency_key)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
    )
    .bind(dto.variant_id)
    .bind(movement_type)
    .bind(dto.quantity_milli)
    .bind(stock_before)
    .bind(stock_after)
    .bind(dto.unit_cost.unwrap_or(0))
    .bind(dto.notes)
    .bind(dto.created_by.as_deref().unwrap_or("system"))
    .bind(dto.idempotency_key)
    .execute(&mut *conn)
    .await?;

    Ok(variant)
}

/// Movimiento ya registrado con esta clave de idempotencia: (variante, cantidad en milésimas).
/// Debe llamarse con la variante bloqueada (`lock_variant_stock`) para que dos
/// envíos simultáneos con la misma clave se serialicen.
pub async fn find_movement_by_key(
    conn: &mut PgConnection,
    key: Uuid,
) -> Result<Option<(i32, i64)>, sqlx::Error> {
    sqlx::query_as::<_, (i32, i64)>(
        "SELECT variant_id, quantity_milli FROM inventory_movements WHERE idempotency_key = $1",
    )
    .bind(key)
    .fetch_optional(&mut *conn)
    .await
}

/// Aplica salida de stock usando una conexión/transacción
/// proporcionada por el llamador.
///
/// IMPORTANTE:
/// No abre ni hace COMMIT de una transacción propia.
/// Esto permite que una venta pueda hacer:
///
/// BEGIN
///   -> crear venta
///   -> descontar inventario
///   -> registrar movimiento de caja
/// COMMIT
///
/// Si algo falla, el llamador puede hacer ROLLBACK de todo.
pub async fn apply_stock_out(
    conn: &mut PgConnection,
    dto: StockOutDto,
    movement_type: MovementType,
) -> Result<ProductVariant, sqlx::Error> {
    stock_out(conn, dto.into(), movement_type, false).await
}

/// Salida de stock con la cantidad en milésimas (1 unidad = 1000).
pub async fn apply_stock_out_milli(
    conn: &mut PgConnection,
    dto: StockOutMilliDto,
    movement_type: MovementType,
) -> Result<ProductVariant, sqlx::Error> {
    stock_out(conn, dto, movement_type, false).await
}

/// Venta de una jornada de ruta: ya ocurrió, así que entra aunque deje las
/// existencias en negativo. Ninguna otra salida debe usar esta función.
pub async fn apply_route_sale_out(
    conn: &mut PgConnection,
    dto: StockOutDto,
) -> Result<ProductVariant, sqlx::Error> {
    stock_out(conn, dto.into(), MovementType::Sale, true).await
}

/// Como `apply_route_sale_out`, con la cantidad en milésimas.
pub async fn apply_route_sale_out_milli(
    conn: &mut PgConnection,
    dto: StockOutMilliDto,
) -> Result<ProductVariant, sqlx::Error> {
    stock_out(conn, dto, MovementType::Sale, true).await
}

async fn stock_out(
    conn: &mut PgConnection,
    dto: StockOutMilliDto,
    movement_type: MovementType,
    already_sold: bool,
) -> Result<ProductVariant, sqlx::Error> {
    // 1. Bloquear la variante y obtener el stock actual
    let (stock_before, allow_negative): (i64, bool) = sqlx::query_as(
        "SELECT stock_milli, allow_negative
         FROM product_variants
         WHERE id = $1
         FOR UPDATE",
    )
    .bind(dto.variant_id)
    .fetch_one(&mut *conn)
    .await?;

    let stock_after = stock_before
        .checked_sub(dto.quantity_milli)
        .filter(|after| fits_legacy_stock(*after))
        .ok_or_else(|| sqlx::Error::Protocol("stock overflow on stock out".into()))?;

    // 2. Validar stock negativo
    if stock_after < 0 && !allow_negative && !already_sold {
        return Err(sqlx::Error::RowNotFound);
    }

    // 3. Actualizar stock
    let variant = sqlx::query_as::<_, ProductVariant>(
        "UPDATE product_variants
         SET stock_milli = $1
         WHERE id = $2
         RETURNING *",
    )
    .bind(stock_after)
    .bind(dto.variant_id)
    .fetch_one(&mut *conn)
    .await?;

    // 4. Registrar movimiento vinculado a la venta si existe sale_id
    sqlx::query(
        "INSERT INTO inventory_movements
             (variant_id, movement_type, quantity_milli, stock_before_milli, stock_after_milli,
              unit_cost, sale_id, reason, notes, created_by, idempotency_key)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)",
    )
    .bind(dto.variant_id)
    .bind(movement_type)
    .bind(dto.quantity_milli)
    .bind(stock_before)
    .bind(stock_after)
    .bind(dto.unit_cost.unwrap_or(0))
    .bind(dto.sale_id)
    .bind(dto.reason)
    .bind(dto.notes)
    .bind(dto.created_by.as_deref().unwrap_or("system"))
    .bind(dto.idempotency_key)
    .execute(&mut *conn)
    .await?;

    Ok(variant)
}

/// Restores sold stock and records its return in the caller's transaction.
/// Cantidad entera: se convierte a milésimas (× 1000).
pub async fn apply_stock_return(
    conn: &mut PgConnection,
    variant_id: i32,
    quantity: i32,
    unit_cost: Option<i64>,
    sale_id: i32,
    notes: &str,
    created_by: &str,
) -> Result<ProductVariant, sqlx::Error> {
    apply_stock_return_milli(
        conn,
        variant_id,
        i64::from(quantity) * QTY_SCALE,
        unit_cost,
        sale_id,
        notes,
        created_by,
    )
    .await
}

/// Devolución de stock con la cantidad en milésimas (1 unidad = 1000).
pub async fn apply_stock_return_milli(
    conn: &mut PgConnection,
    variant_id: i32,
    quantity_milli: i64,
    unit_cost: Option<i64>,
    sale_id: i32,
    notes: &str,
    created_by: &str,
) -> Result<ProductVariant, sqlx::Error> {
    let stock_before = sqlx::query_scalar::<_, i64>(
        "SELECT stock_milli FROM product_variants WHERE id = $1 FOR UPDATE",
    )
    .bind(variant_id)
    .fetch_one(&mut *conn)
    .await?;
    let stock_after = stock_before
        .checked_add(quantity_milli)
        .filter(|after| fits_legacy_stock(*after))
        .ok_or(sqlx::Error::Protocol(
            "stock overflow on sale return".into(),
        ))?;

    let variant = sqlx::query_as::<_, ProductVariant>(
        "UPDATE product_variants SET stock_milli = $1 WHERE id = $2 RETURNING *",
    )
    .bind(stock_after)
    .bind(variant_id)
    .fetch_one(&mut *conn)
    .await?;

    sqlx::query(
        "INSERT INTO inventory_movements
             (variant_id, movement_type, quantity_milli, stock_before_milli, stock_after_milli,
              unit_cost, sale_id, notes, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
    )
    .bind(variant_id)
    .bind(MovementType::SaleReturn)
    .bind(quantity_milli)
    .bind(stock_before)
    .bind(stock_after)
    .bind(unit_cost.unwrap_or(0))
    .bind(sale_id)
    .bind(notes)
    .bind(created_by)
    .execute(&mut *conn)
    .await?;

    Ok(variant)
}

/// Ajuste por conteo físico sobre la conexión/transacción del llamador.
/// Stock real entero: se convierte a milésimas (× 1000).
pub async fn apply_stock_adjustment(
    conn: &mut PgConnection,
    dto: StockAdjustmentDto,
) -> Result<ProductVariant, sqlx::Error> {
    apply_stock_adjustment_milli(conn, dto.into()).await
}

/// Ajuste por conteo físico con el stock real en milésimas (1 unidad = 1000).
pub async fn apply_stock_adjustment_milli(
    conn: &mut PgConnection,
    dto: StockAdjustmentMilliDto,
) -> Result<ProductVariant, sqlx::Error> {
    let stock_before = sqlx::query_scalar::<_, i64>(
        "SELECT stock_milli FROM product_variants WHERE id = $1 FOR UPDATE",
    )
    .bind(dto.variant_id)
    .fetch_one(&mut *conn)
    .await?;

    let diff = (dto.actual_stock_milli - stock_before).abs();

    let variant = sqlx::query_as::<_, ProductVariant>(
        "UPDATE product_variants SET stock_milli = $1 WHERE id = $2 RETURNING *",
    )
    .bind(dto.actual_stock_milli)
    .bind(dto.variant_id)
    .fetch_one(&mut *conn)
    .await?;

    // Solo registrar movimiento si hubo diferencia
    if diff > 0 {
        sqlx::query(
            "INSERT INTO inventory_movements
                 (variant_id, movement_type, quantity_milli, stock_before_milli,
                  stock_after_milli, unit_cost, reason, notes, created_by)
             VALUES ($1, 'adjustment', $2, $3, $4, 0, $5, $6, $7)",
        )
        .bind(dto.variant_id)
        .bind(diff)
        .bind(stock_before)
        .bind(dto.actual_stock_milli)
        .bind(dto.reason)
        .bind(dto.notes)
        .bind(dto.created_by.as_deref().unwrap_or("system"))
        .execute(&mut *conn)
        .await?;
    }

    Ok(variant)
}

/// Stock actual (unidades enteras, piso) con lock de fila, dentro de la transacción del llamador.
pub async fn lock_variant_stock(
    conn: &mut PgConnection,
    variant_id: i32,
) -> Result<i32, sqlx::Error> {
    sqlx::query_scalar::<_, i32>("SELECT stock FROM product_variants WHERE id = $1 FOR UPDATE")
        .bind(variant_id)
        .fetch_one(&mut *conn)
        .await
}

/// Stock actual en milésimas con lock de fila, dentro de la transacción del llamador.
pub async fn lock_variant_stock_milli(
    conn: &mut PgConnection,
    variant_id: i32,
) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar::<_, i64>("SELECT stock_milli FROM product_variants WHERE id = $1 FOR UPDATE")
        .bind(variant_id)
        .fetch_one(&mut *conn)
        .await
}

/// ¿La variante ya tuvo fracciones (existencias, movimientos o ventas con decimales)?
/// Si es así no se puede apagar la casilla «Caja».
pub async fn variant_has_fraction_history(
    conn: &mut PgConnection,
    variant_id: i32,
) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS (SELECT 1 FROM product_variants v
                         WHERE v.id = $1 AND v.stock_milli % 1000 <> 0)
             OR EXISTS (SELECT 1 FROM inventory_movements m
                         WHERE m.variant_id = $1
                           AND (m.quantity_milli % 1000 <> 0
                                OR m.stock_before_milli % 1000 <> 0
                                OR m.stock_after_milli % 1000 <> 0))
             OR EXISTS (SELECT 1 FROM sale_items si
                         WHERE si.variant_id = $1 AND si.quantity_milli % 1000 <> 0)",
    )
    .bind(variant_id)
    .fetch_one(&mut *conn)
    .await
}

pub async fn next_barcode_seq(pool: &PgPool) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar!("SELECT nextval('internal_barcode_seq') AS \"nextval!\"")
        .fetch_one(pool)
        .await
}

pub async fn barcode_exists(pool: &PgPool, barcode: &str) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar!(
        "SELECT EXISTS(SELECT 1 FROM product_variants WHERE barcode = $1) AS \"exists!\"",
        barcode
    )
    .fetch_one(pool)
    .await
}

// ============================================================
// KARDEX
// ============================================================

pub async fn get_kardex(
    pool: &PgPool,
    filter: &KardexFilterDto,
) -> Result<(Vec<MovementWithDetails>, i64), sqlx::Error> {
    let page = filter.page.unwrap_or(1).max(1);
    let page_size = filter.page_size.unwrap_or(50).clamp(1, 200);
    let offset = (page - 1) * page_size;

    let rows = sqlx::query_as::<_, MovementWithDetails>(
        r#"SELECT
               m.id, m.variant_id,
               m.movement_type,
               m.quantity, m.stock_before, m.stock_after,
               m.unit_cost, m.sale_id, m.purchase_id,
               m.reason,
               m.notes, m.created_by, m.created_at,
               p.name  AS product_name,
               v.attributes, v.sku, v.barcode,
               m.quantity_milli, m.stock_before_milli, m.stock_after_milli
           FROM inventory_movements m
           JOIN product_variants v ON v.id = m.variant_id
           JOIN products         p ON p.id = v.product_id
           WHERE ($1::INT  IS NULL OR m.variant_id = $1)
             AND ($2::INT  IS NULL OR v.product_id = $2)
             AND ($3::TEXT IS NULL OR m.movement_type::TEXT = $3)
             AND ($4::DATE IS NULL OR m.created_at >= $4::DATE::TIMESTAMPTZ)
             AND ($5::DATE IS NULL OR m.created_at < ($5::DATE + 1)::TIMESTAMPTZ)
           ORDER BY m.created_at DESC, m.id DESC
           LIMIT $6 OFFSET $7"#,
    )
    .bind(filter.variant_id)
    .bind(filter.product_id)
    .bind(filter.movement_type.as_deref())
    .bind(filter.date_from)
    .bind(filter.date_to)
    .bind(page_size)
    .bind(offset)
    .fetch_all(pool)
    .await?;

    let total = sqlx::query_scalar!(
        "SELECT COUNT(*) FROM inventory_movements m
         JOIN product_variants v ON v.id = m.variant_id
         WHERE ($1::INT  IS NULL OR m.variant_id = $1)
           AND ($2::INT  IS NULL OR v.product_id = $2)
           AND ($3::TEXT IS NULL OR m.movement_type::TEXT = $3)
           AND ($4::DATE IS NULL OR m.created_at >= $4::DATE::TIMESTAMPTZ)
           AND ($5::DATE IS NULL OR m.created_at < ($5::DATE + 1)::TIMESTAMPTZ)",
        filter.variant_id,
        filter.product_id,
        filter.movement_type,
        filter.date_from,
        filter.date_to
    )
    .fetch_one(pool)
    .await?
    .unwrap_or(0);

    Ok((rows, total))
}

// ============================================================
// ALERTAS DE STOCK
// ============================================================

pub async fn get_low_stock_items(pool: &PgPool) -> Result<Vec<LowStockItemDto>, sqlx::Error> {
    sqlx::query_as::<_, LowStockItemDto>(
        r#"SELECT
               v.id AS variant_id,
               p.name AS product_name,
               v.attributes,
               v.barcode,
               v.stock,
               v.stock_min,
               CASE WHEN v.stock_milli <= 0 THEN 'out_of_stock' ELSE 'low' END AS stock_status,
               v.stock_milli
           FROM product_variants v
           JOIN products p ON p.id = v.product_id
           WHERE v.is_active = TRUE
             AND p.is_active = TRUE
             AND v.stock_milli <= v.stock_min::BIGINT * 1000
           ORDER BY v.stock_milli ASC, p.name ASC"#,
    )
    .fetch_all(pool)
    .await
}

pub async fn get_inventory_value(pool: &PgPool) -> Result<InventoryValueDto, sqlx::Error> {
    let query = format!(
        r#"{ACTIVE_INVENTORY_VARIANTS_CTE}
           SELECT
               COALESCE(
                   SUM(GREATEST(stock_milli, 0)::NUMERIC * cost::NUMERIC / 1000)
                       FILTER (WHERE cost > 0), 0
               )::BIGINT AS value_at_cost,
               COALESCE(
                   SUM(GREATEST(stock_milli, 0)::NUMERIC * price::NUMERIC / 1000)
                       FILTER (WHERE cost > 0), 0
               )::BIGINT AS potential_sale_value,
               COUNT(*) FILTER (WHERE cost = 0 AND stock_milli > 0)::BIGINT
                   AS variants_without_cost,
               COUNT(*) FILTER (WHERE stock_milli < 0)::BIGINT
                   AS negative_stock_variants,
               COUNT(*) FILTER (WHERE cost > 0)::BIGINT AS variants_valued
           FROM active_inventory_variants"#
    );
    let row = sqlx::query_as::<_, InventoryValueRow>(&query)
        .fetch_one(pool)
        .await?;
    Ok(InventoryValueDto {
        value_at_cost: row.value_at_cost,
        potential_sale_value: row.potential_sale_value,
        variants_without_cost: row.variants_without_cost,
        negative_stock_variants: row.negative_stock_variants,
        variants_valued: row.variants_valued,
    })
}

pub async fn get_product_stock_stats(
    pool: &PgPool,
    product_ids: &[i32],
) -> Result<Vec<ProductStockStatsDto>, sqlx::Error> {
    sqlx::query_as::<_, ProductStockStatsDto>(
        r#"SELECT
               product_id,
               COUNT(*) AS variant_count,
               COALESCE(SUM(stock), 0)::BIGINT AS total_stock,
               COALESCE(SUM(stock_milli), 0)::BIGINT AS total_stock_milli,
               COALESCE(MIN(stock_min), 0) AS min_stock_min,
               COALESCE(MIN(price) FILTER (WHERE is_active), 0) AS min_price,
               COALESCE(MAX(price) FILTER (WHERE is_active), 0) AS max_price,
               COUNT(*) FILTER (WHERE is_active AND stock_milli > 0
                                  AND stock_milli <= stock_min::BIGINT * 1000) AS low_variants,
               COUNT(*) FILTER (WHERE is_active AND stock_milli <= 0) AS out_variants,
               COUNT(*) FILTER (WHERE is_active AND NOT EXISTS (
                   SELECT 1 FROM supplier_variants sv
                   JOIN suppliers s ON s.id = sv.supplier_id AND s.is_active
                   WHERE sv.variant_id = product_variants.id)) AS without_supplier
           FROM product_variants
           WHERE product_id = ANY($1)
           GROUP BY product_id"#,
    )
    .bind(product_ids)
    .fetch_all(pool)
    .await
}

pub async fn get_export_rows(pool: &PgPool) -> Result<Vec<ExportVariantRow>, sqlx::Error> {
    sqlx::query_as::<_, ExportVariantRow>(
        r#"SELECT
               v.id AS variant_id,
               p.id AS product_id,
               p.name AS product_name,
               p.brand,
               c.name AS category_name,
               p.description,
               v.sku,
               v.barcode,
               v.price,
               v.cost,
               v.stock,
               v.stock_min,
               v.attributes,
               v.allow_negative,
               (v.is_active AND p.is_active) AS is_active,
               v.fractional,
               v.stock_milli,
               (SELECT string_agg(s.name, '; ' ORDER BY sv.is_preferred DESC, s.name)
                  FROM supplier_variants sv
                  JOIN suppliers s ON s.id = sv.supplier_id AND s.is_active
                 WHERE sv.variant_id = v.id) AS suppliers
           FROM product_variants v
           JOIN products p ON p.id = v.product_id
           JOIN categories c ON c.id = p.category_id
           ORDER BY c.name, p.name, v.id"#,
    )
    .fetch_all(pool)
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Utc;

    fn variant() -> ProductVariant {
        ProductVariant {
            id: 1,
            product_id: 7,
            attributes: json!({ "talla": "M" }),
            sku: Some("A1".to_string()),
            barcode: None,
            price: 4_500_000,
            cost: 2_000_000,
            stock: 3,
            stock_min: 1,
            allow_negative: false,
            is_active: true,
            created_at: Utc::now(),
            updated_at: Utc::now(),
            fractional: false,
            stock_milli: 3_000,
        }
    }

    #[test]
    fn identical_variants_have_no_changes() {
        assert!(variant_changes(&variant(), &variant()).is_empty());
    }

    #[test]
    fn only_changed_fields_are_reported_with_before_and_after() {
        let before = variant();
        let mut after = variant();
        after.price = 4_800_000;
        after.is_active = false;
        after.sku = None;

        let changes = variant_changes(&before, &after);

        assert_eq!(changes.len(), 3);
        assert_eq!(
            changes["price"],
            json!({ "from": 4_500_000, "to": 4_800_000 })
        );
        assert_eq!(changes["is_active"], json!({ "from": true, "to": false }));
        assert_eq!(changes["sku"], json!({ "from": "A1", "to": null }));
    }

    #[test]
    fn attributes_change_is_detected() {
        let before = variant();
        let mut after = variant();
        after.attributes = json!({ "talla": "L" });

        let changes = variant_changes(&before, &after);

        assert_eq!(changes.len(), 1);
        assert_eq!(
            changes["attributes"],
            json!({ "from": { "talla": "M" }, "to": { "talla": "L" } })
        );
    }

    #[test]
    fn fractional_change_is_audited() {
        let before = variant();
        let mut after = variant();
        after.fractional = true;

        let changes = variant_changes(&before, &after);

        assert_eq!(changes.len(), 1);
        assert_eq!(changes["fractional"], json!({ "from": false, "to": true }));
    }

    #[test]
    fn legacy_stock_fits_only_when_the_floor_is_an_i32() {
        assert!(fits_legacy_stock(0));
        assert!(fits_legacy_stock(-1));
        assert!(fits_legacy_stock(2_147_483_647_999));
        assert!(!fits_legacy_stock(2_147_483_648_000));
        assert!(fits_legacy_stock(-2_147_483_648_000));
        assert!(!fits_legacy_stock(-2_147_483_648_001));
    }

    #[test]
    fn stock_and_timestamps_are_not_audited_here() {
        let before = variant();
        let mut after = variant();
        after.stock = 99;
        after.stock_milli = 99_500;
        after.updated_at = Utc::now() + chrono::Duration::seconds(5);

        assert!(variant_changes(&before, &after).is_empty());
    }
}
