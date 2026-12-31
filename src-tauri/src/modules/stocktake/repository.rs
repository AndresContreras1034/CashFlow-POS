use sqlx::PgConnection;

use super::dto::{StocktakeCountLineDto, StocktakeReviewLineDto, StocktakeSummaryDto};
use super::models::{Stocktake, StocktakeStatus};

pub async fn query_stocktakes(
    conn: &mut PgConnection,
    id: Option<i32>,
) -> Result<Vec<Stocktake>, sqlx::Error> {
    sqlx::query_as!(
        Stocktake,
        r#"SELECT
               s.id,
               s.category_id,
               c.name AS "category_name?",
               s.status AS "status: StocktakeStatus",
               s.notes,
               s.created_by,
               s.created_at,
               s.applied_at,
               s.cancelled_at,
               (SELECT COUNT(*) FROM stocktake_lines l
                 WHERE l.stocktake_id = s.id) AS "total_lines!",
               (SELECT COUNT(*) FROM stocktake_lines l
                 WHERE l.stocktake_id = s.id AND l.counted_stock IS NOT NULL) AS "counted_lines!"
           FROM stocktakes s
           LEFT JOIN categories c ON c.id = s.category_id
           WHERE ($1::INT IS NULL OR s.id = $1)
           ORDER BY s.id DESC
           LIMIT 50"#,
        id
    )
    .fetch_all(&mut *conn)
    .await
}

pub async fn get_open_stocktake_id(conn: &mut PgConnection) -> Result<Option<i32>, sqlx::Error> {
    sqlx::query_scalar!("SELECT id FROM stocktakes WHERE status = 'counting'")
        .fetch_optional(&mut *conn)
        .await
}

pub async fn insert_stocktake(
    conn: &mut PgConnection,
    category_id: Option<i32>,
    notes: Option<String>,
    created_by: &str,
) -> Result<i32, sqlx::Error> {
    sqlx::query_scalar!(
        "INSERT INTO stocktakes (category_id, notes, created_by)
         VALUES ($1, $2, $3) RETURNING id",
        category_id,
        notes,
        created_by
    )
    .fetch_one(&mut *conn)
    .await
}

pub async fn insert_lines(
    conn: &mut PgConnection,
    stocktake_id: i32,
    category_id: Option<i32>,
) -> Result<u64, sqlx::Error> {
    let result = sqlx::query(
        "WITH locked_variants AS (
             SELECT v.id, v.stock, v.stock_milli
             FROM product_variants v
             JOIN products p ON p.id = v.product_id
             WHERE v.is_active = TRUE
               AND p.is_active = TRUE
               AND ($2::INT IS NULL OR p.category_id = $2)
             ORDER BY v.id
             FOR UPDATE OF v
         )
         INSERT INTO stocktake_lines
             (stocktake_id, variant_id, expected_stock, stock_at_count,
              expected_stock_milli, stock_at_count_milli)
         SELECT $1, id, stock, stock, stock_milli, stock_milli
         FROM locked_variants",
    )
    .bind(stocktake_id)
    .bind(category_id)
    .execute(&mut *conn)
    .await?;
    Ok(result.rows_affected())
}

pub async fn lock_stocktake_status(
    conn: &mut PgConnection,
    id: i32,
) -> Result<Option<StocktakeStatus>, sqlx::Error> {
    sqlx::query_scalar!(
        r#"SELECT status AS "status!: StocktakeStatus"
           FROM stocktakes WHERE id = $1 FOR UPDATE"#,
        id
    )
    .fetch_optional(&mut *conn)
    .await
}

pub async fn mark_applied(conn: &mut PgConnection, id: i32) -> Result<(), sqlx::Error> {
    sqlx::query!(
        "UPDATE stocktakes SET status = 'applied', applied_at = NOW() WHERE id = $1",
        id
    )
    .execute(&mut *conn)
    .await?;
    Ok(())
}

pub async fn mark_cancelled(conn: &mut PgConnection, id: i32) -> Result<u64, sqlx::Error> {
    let result = sqlx::query!(
        "UPDATE stocktakes SET status = 'cancelled', cancelled_at = NOW()
         WHERE id = $1 AND status = 'counting'",
        id
    )
    .execute(&mut *conn)
    .await?;
    Ok(result.rows_affected())
}

pub async fn get_count_lines(
    conn: &mut PgConnection,
    stocktake_id: i32,
    search: Option<String>,
    only_pending: bool,
    limit: i64,
    offset: i64,
) -> Result<(Vec<StocktakeCountLineDto>, i64), sqlx::Error> {
    let rows = sqlx::query_as::<_, StocktakeCountLineDto>(
        r#"SELECT
               v.id AS variant_id,
               p.name AS product_name,
               v.attributes,
               v.sku,
               v.barcode,
               l.counted_stock,
               l.counted_stock_milli,
               v.fractional
           FROM stocktake_lines l
           JOIN product_variants v ON v.id = l.variant_id
           JOIN products p ON p.id = v.product_id
           WHERE l.stocktake_id = $1
             AND ($2::TEXT IS NULL
                  OR p.name ILIKE $2 OR p.brand ILIKE $2
                  OR v.sku ILIKE $2 OR v.barcode ILIKE $2)
             AND ($3::BOOL = FALSE OR l.counted_stock_milli IS NULL)
           ORDER BY p.name, v.id
           LIMIT $4 OFFSET $5"#,
    )
    .bind(stocktake_id)
    .bind(search.clone())
    .bind(only_pending)
    .bind(limit)
    .bind(offset)
    .fetch_all(&mut *conn)
    .await?;

    let total: i64 = sqlx::query_scalar(
        r#"SELECT COUNT(*)
           FROM stocktake_lines l
           JOIN product_variants v ON v.id = l.variant_id
           JOIN products p ON p.id = v.product_id
           WHERE l.stocktake_id = $1
             AND ($2::TEXT IS NULL
                  OR p.name ILIKE $2 OR p.brand ILIKE $2
                  OR v.sku ILIKE $2 OR v.barcode ILIKE $2)
             AND ($3::BOOL = FALSE OR l.counted_stock_milli IS NULL)"#,
    )
    .bind(stocktake_id)
    .bind(search)
    .bind(only_pending)
    .fetch_one(&mut *conn)
    .await?;

    Ok((rows, total))
}

pub async fn find_count_lines_by_code(
    conn: &mut PgConnection,
    stocktake_id: i32,
    code: &str,
) -> Result<Vec<StocktakeCountLineDto>, sqlx::Error> {
    sqlx::query_as::<_, StocktakeCountLineDto>(
        r#"SELECT
               v.id AS variant_id,
               p.name AS product_name,
               v.attributes,
               v.sku,
               v.barcode,
               l.counted_stock,
               l.counted_stock_milli,
               v.fractional
           FROM stocktake_lines l
           JOIN product_variants v ON v.id = l.variant_id
           JOIN products p ON p.id = v.product_id
           WHERE l.stocktake_id = $1
             AND (LOWER(v.barcode) = LOWER($2) OR LOWER(v.sku) = LOWER($2))
           ORDER BY v.id"#,
    )
    .bind(stocktake_id)
    .bind(code)
    .fetch_all(&mut *conn)
    .await
}

/// ¿La variante de esa línea es «Caja»? `None` si no forma parte de la toma.
pub async fn line_is_fractional(
    conn: &mut PgConnection,
    stocktake_id: i32,
    variant_id: i32,
) -> Result<Option<bool>, sqlx::Error> {
    sqlx::query_scalar::<_, bool>(
        "SELECT v.fractional
         FROM stocktake_lines l
         JOIN product_variants v ON v.id = l.variant_id
         WHERE l.stocktake_id = $1 AND l.variant_id = $2",
    )
    .bind(stocktake_id)
    .bind(variant_id)
    .fetch_optional(&mut *conn)
    .await
}

/// Fija (o borra, con `None`) el conteo de una línea, en milésimas (1 unidad = 1000).
pub async fn set_count(
    conn: &mut PgConnection,
    stocktake_id: i32,
    variant_id: i32,
    counted_milli: Option<i64>,
) -> Result<u64, sqlx::Error> {
    let result = sqlx::query(
        // La referencia es lo que había al contar esta línea, no al abrir el conteo.
        "UPDATE stocktake_lines l
         SET counted_stock_milli = $3,
             counted_at = CASE WHEN $3::BIGINT IS NULL THEN NULL ELSE NOW() END,
             stock_at_count = v.stock,
             stock_at_count_milli = v.stock_milli
         FROM product_variants v
         WHERE l.stocktake_id = $1 AND l.variant_id = $2 AND v.id = l.variant_id",
    )
    .bind(stocktake_id)
    .bind(variant_id)
    .bind(counted_milli)
    .execute(&mut *conn)
    .await?;
    Ok(result.rows_affected())
}

/// Suma una unidad entera al conteo (escaneo). Devuelve el conteo en unidades enteras (piso).
pub async fn increment_count(
    conn: &mut PgConnection,
    stocktake_id: i32,
    variant_id: i32,
) -> Result<Option<i32>, sqlx::Error> {
    sqlx::query_scalar(
        "UPDATE stocktake_lines l
         SET counted_stock_milli = COALESCE(l.counted_stock_milli, 0) + 1000,
             counted_at = NOW(),
             stock_at_count = CASE WHEN l.counted_stock_milli IS NULL THEN v.stock ELSE l.stock_at_count END,
             stock_at_count_milli =
                 CASE WHEN l.counted_stock_milli IS NULL THEN v.stock_milli ELSE l.stock_at_count_milli END
         FROM product_variants v
         WHERE l.stocktake_id = $1
           AND l.variant_id = $2
           AND v.id = l.variant_id
           AND COALESCE(l.counted_stock_milli, 0) < 2147483647000
         RETURNING l.counted_stock",
    )
    .bind(stocktake_id)
    .bind(variant_id)
    .fetch_optional(&mut *conn)
    .await
}

pub async fn get_review_summary(
    conn: &mut PgConnection,
    stocktake_id: i32,
) -> Result<StocktakeSummaryDto, sqlx::Error> {
    sqlx::query_as::<_, StocktakeSummaryDto>(
        r#"SELECT
               COUNT(*) FILTER (WHERE l.counted_stock_milli IS NULL) AS uncounted,
               COUNT(*) FILTER (WHERE l.counted_stock_milli IS NOT NULL
                                  AND l.counted_stock_milli = l.stock_at_count_milli) AS matching,
               COUNT(*) FILTER (WHERE l.counted_stock_milli IS NOT NULL
                                  AND l.counted_stock_milli <> l.stock_at_count_milli) AS with_difference,
               FLOOR(COALESCE(SUM(l.counted_stock_milli - l.stock_at_count_milli)
                        FILTER (WHERE l.counted_stock_milli > l.stock_at_count_milli), 0)
                     / 1000)::BIGINT AS surplus_units,
               FLOOR(COALESCE(SUM(l.stock_at_count_milli - l.counted_stock_milli)
                        FILTER (WHERE l.counted_stock_milli < l.stock_at_count_milli), 0)
                     / 1000)::BIGINT AS shortage_units,
               COUNT(*) FILTER (WHERE v.stock_milli <> l.expected_stock_milli) AS moved_during_count,
               COALESCE(SUM(l.counted_stock_milli - l.stock_at_count_milli)
                        FILTER (WHERE l.counted_stock_milli > l.stock_at_count_milli), 0)::BIGINT
                   AS surplus_milli,
               COALESCE(SUM(l.stock_at_count_milli - l.counted_stock_milli)
                        FILTER (WHERE l.counted_stock_milli < l.stock_at_count_milli), 0)::BIGINT
                   AS shortage_milli
           FROM stocktake_lines l
           JOIN product_variants v ON v.id = l.variant_id
           WHERE l.stocktake_id = $1"#,
    )
    .bind(stocktake_id)
    .fetch_one(&mut *conn)
    .await
}

pub async fn get_review_lines(
    conn: &mut PgConnection,
    stocktake_id: i32,
) -> Result<Vec<StocktakeReviewLineDto>, sqlx::Error> {
    sqlx::query_as::<_, StocktakeReviewLineDto>(
        r#"SELECT
               v.id AS variant_id,
               p.name AS product_name,
               v.attributes,
               v.sku,
               v.barcode,
               l.expected_stock,
               v.stock AS current_stock,
               l.counted_stock,
               FLOOR((l.counted_stock_milli - l.stock_at_count_milli)::NUMERIC / 1000)::BIGINT AS difference,
               (v.stock_milli <> l.expected_stock_milli) AS moved_during_count,
               l.expected_stock_milli,
               v.stock_milli AS current_stock_milli,
               l.counted_stock_milli,
               (l.counted_stock_milli - l.stock_at_count_milli) AS difference_milli,
               v.fractional
           FROM stocktake_lines l
           JOIN product_variants v ON v.id = l.variant_id
           JOIN products p ON p.id = v.product_id
           WHERE l.stocktake_id = $1
             AND l.counted_stock_milli IS NOT NULL
             AND l.counted_stock_milli <> l.stock_at_count_milli
           ORDER BY p.name, v.id"#,
    )
    .bind(stocktake_id)
    .fetch_all(&mut *conn)
    .await
}

/// Líneas contadas: (variante, conteo, existencias al iniciar el conteo), todo en milésimas.
pub async fn get_counted_lines(
    conn: &mut PgConnection,
    stocktake_id: i32,
) -> Result<Vec<(i32, i64, i64)>, sqlx::Error> {
    sqlx::query_as::<_, (i32, i64, i64)>(
        r#"SELECT variant_id, counted_stock_milli, stock_at_count_milli
           FROM stocktake_lines
           WHERE stocktake_id = $1 AND counted_stock_milli IS NOT NULL
           ORDER BY variant_id"#,
    )
    .bind(stocktake_id)
    .fetch_all(&mut *conn)
    .await
}

/// Existencias actuales en milésimas, con lock de fila.
pub async fn lock_variant_stock_milli(
    conn: &mut PgConnection,
    variant_id: i32,
) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar::<_, i64>("SELECT stock_milli FROM product_variants WHERE id = $1 FOR UPDATE")
        .bind(variant_id)
        .fetch_one(&mut *conn)
        .await
}
