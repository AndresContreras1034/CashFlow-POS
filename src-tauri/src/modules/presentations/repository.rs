use sqlx::{PgConnection, Postgres, Transaction};

use super::dto::PresentationInput;
use super::models::{Presentation, PresentationSummary};

const COLUMNS: &str = "id, variant_id, name, kind, units, barcode, price_rule, reference_id, \
     adjust_bps, rounding_step, price, is_active, for_purchase, for_sale, created_by, created_at, updated_at";

#[derive(sqlx::FromRow)]
pub struct VariantPrices {
    pub price: i64,
    pub cost: i64,
    pub is_active: bool,
}

pub async fn variant_prices(
    conn: &mut PgConnection,
    variant_id: i32,
) -> Result<Option<VariantPrices>, sqlx::Error> {
    sqlx::query_as("SELECT price, cost, is_active FROM product_variants WHERE id = $1")
        .bind(variant_id)
        .fetch_optional(&mut *conn)
        .await
}

pub async fn lock_variant(
    tx: &mut Transaction<'_, Postgres>,
    variant_id: i32,
) -> Result<(), sqlx::Error> {
    sqlx::query("SELECT id FROM product_variants WHERE id = $1 FOR UPDATE")
        .bind(variant_id)
        .fetch_optional(&mut **tx)
        .await?;
    Ok(())
}

/// Mismo criterio con el que la importación identifica una variante.
pub async fn barcode_taken_by_variant(
    conn: &mut PgConnection,
    code: &str,
) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM product_variants
                        WHERE barcode = $1 OR sku = $1 OR id::TEXT = $1)",
    )
    .bind(code)
    .fetch_one(&mut *conn)
    .await
}

/// ¿Otra presentación ya usa este código?
pub async fn barcode_taken_by_presentation(
    conn: &mut PgConnection,
    code: &str,
) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM product_presentations WHERE barcode = $1)")
        .bind(code)
        .fetch_one(&mut *conn)
        .await
}

pub async fn get(conn: &mut PgConnection, id: i32) -> Result<Option<Presentation>, sqlx::Error> {
    sqlx::query_as(&format!(
        "SELECT {COLUMNS} FROM product_presentations WHERE id = $1"
    ))
    .bind(id)
    .fetch_optional(&mut *conn)
    .await
}

/// ¿La presentación ya se usó? Con ventas importadas o con su código enviado a
/// algún celular (aparece en un inventario guardado), sus unidades ya no se
/// pueden reinterpretar: un celular con el inventario viejo seguiría vendiéndola.
pub async fn is_in_use(conn: &mut PgConnection, id: i32) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM sale_presentation_lines WHERE presentation_id = $1)
             OR EXISTS(SELECT 1 FROM product_presentations p
                       JOIN inventory_snapshots s ON jsonb_exists(s.prices, p.barcode)
                       WHERE p.id = $1 AND p.barcode IS NOT NULL)",
    )
    .bind(id)
    .fetch_one(&mut *conn)
    .await
}

pub async fn list(
    conn: &mut PgConnection,
    variant_id: i32,
) -> Result<Vec<Presentation>, sqlx::Error> {
    sqlx::query_as(&format!(
        "SELECT {COLUMNS} FROM product_presentations WHERE variant_id = $1
         ORDER BY is_active DESC, units DESC, id"
    ))
    .bind(variant_id)
    .fetch_all(&mut *conn)
    .await
}

pub async fn has_active_dependents(
    conn: &mut PgConnection,
    id: i32,
) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM product_presentations WHERE reference_id = $1 AND is_active)",
    )
    .bind(id)
    .fetch_one(&mut *conn)
    .await
}

pub async fn insert(
    conn: &mut PgConnection,
    input: &PresentationInput,
    name: &str,
    barcode: &Option<String>,
    price: i64,
    created_by: Option<&str>,
    for_sale: bool,
) -> Result<Presentation, sqlx::Error> {
    sqlx::query_as(&format!(
        "INSERT INTO product_presentations
            (variant_id, name, kind, units, barcode, price_rule, reference_id,
             adjust_bps, rounding_step, price, created_by, for_purchase, for_sale)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         RETURNING {COLUMNS}"
    ))
    .bind(input.variant_id)
    .bind(name)
    .bind(&input.kind)
    .bind(input.units)
    .bind(barcode)
    .bind(&input.price_rule)
    .bind(input.reference_id)
    .bind(input.adjust_bps)
    .bind(input.rounding_step)
    .bind(price)
    .bind(created_by)
    .bind(input.for_purchase)
    .bind(for_sale)
    .fetch_one(&mut *conn)
    .await
}

pub async fn update(
    conn: &mut PgConnection,
    id: i32,
    input: &PresentationInput,
    name: &str,
    barcode: &Option<String>,
    price: i64,
    for_sale: bool,
) -> Result<Presentation, sqlx::Error> {
    sqlx::query_as(&format!(
        "UPDATE product_presentations
         SET name = $2, kind = $3, units = $4, barcode = $5, price_rule = $6,
             reference_id = $7, adjust_bps = $8, rounding_step = $9, price = $10,
             for_purchase = $11, for_sale = $12, updated_at = NOW()
         WHERE id = $1
         RETURNING {COLUMNS}"
    ))
    .bind(id)
    .bind(name)
    .bind(&input.kind)
    .bind(input.units)
    .bind(barcode)
    .bind(&input.price_rule)
    .bind(input.reference_id)
    .bind(input.adjust_bps)
    .bind(input.rounding_step)
    .bind(price)
    .bind(input.for_purchase)
    .bind(for_sale)
    .fetch_one(&mut *conn)
    .await
}

pub async fn set_active(
    conn: &mut PgConnection,
    id: i32,
    active: bool,
) -> Result<Presentation, sqlx::Error> {
    sqlx::query_as(&format!(
        "UPDATE product_presentations SET is_active = $2, updated_at = NOW()
         WHERE id = $1 RETURNING {COLUMNS}"
    ))
    .bind(id)
    .bind(active)
    .fetch_one(&mut *conn)
    .await
}

pub async fn set_price(conn: &mut PgConnection, id: i32, price: i64) -> Result<(), sqlx::Error> {
    sqlx::query("UPDATE product_presentations SET price = $2, updated_at = NOW() WHERE id = $1")
        .bind(id)
        .bind(price)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// Presentaciones activas de muchas variantes en UNA consulta (sin N+1).
pub async fn list_for_variants(
    conn: &mut PgConnection,
    variant_ids: &[i32],
) -> Result<Vec<PresentationSummary>, sqlx::Error> {
    sqlx::query_as(
        "SELECT variant_id, id, name, kind, units, price, for_purchase, for_sale
         FROM product_presentations
         WHERE variant_id = ANY($1) AND is_active
         ORDER BY variant_id, units DESC, id",
    )
    .bind(variant_ids)
    .fetch_all(&mut *conn)
    .await
}

/// Asigna el código y enciende «se vende» en un solo UPDATE (la restricción
/// `ck_presentation_sale_needs_code` exige ambos a la vez).
pub async fn enable_sale_with_code(
    conn: &mut PgConnection,
    id: i32,
    code: &str,
) -> Result<Presentation, sqlx::Error> {
    sqlx::query_as(&format!(
        "UPDATE product_presentations SET barcode = $2, for_sale = TRUE, updated_at = NOW()
         WHERE id = $1 RETURNING {COLUMNS}"
    ))
    .bind(id)
    .bind(code)
    .fetch_one(&mut *conn)
    .await
}
