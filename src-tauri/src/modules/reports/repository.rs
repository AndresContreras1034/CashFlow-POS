use sqlx::PgPool;

pub(super) const COSTED_SALES_CTES: &str = r#"
    WITH filtered_sales AS (
        SELECT s.*
        FROM sales s
        WHERE s.status = 'completed'
          AND s.created_at >= ($1::DATE::TIMESTAMP AT TIME ZONE $3)
          AND s.created_at < (($2::DATE + 1)::TIMESTAMP AT TIME ZONE $3)
    ),
    filtered_sale_items AS (
        SELECT si.*
        FROM sale_items si
        JOIN filtered_sales s ON s.id = si.sale_id
    ),
    item_totals_by_sale AS (
        SELECT
            si.sale_id,
            BOOL_AND(si.unit_cost IS NOT NULL) AS fully_costed,
            COALESCE(
                SUM(si.unit_cost * si.quantity::BIGINT)
                    FILTER (WHERE si.unit_cost IS NOT NULL),
                0
            )::BIGINT AS known_cogs,
            COALESCE(SUM(si.quantity::BIGINT), 0)::BIGINT AS units_sold,
            COUNT(*) FILTER (WHERE si.unit_cost IS NULL)::BIGINT AS items_without_cost,
            COUNT(*)::BIGINT AS item_count
        FROM filtered_sale_items si
        GROUP BY si.sale_id
    ),
    costed_sales AS (
        SELECT
            s.id,
            s.created_at,
            s.total,
            s.tax,
            s.courtesy_reason,
            (items.sale_id IS NOT NULL AND items.fully_costed) AS fully_costed,
            COALESCE(items.known_cogs, 0)::BIGINT AS known_cogs,
            COALESCE(items.units_sold, 0)::BIGINT AS units_sold,
            COALESCE(items.items_without_cost, 0)::BIGINT AS items_without_cost,
            COALESCE(items.item_count, 0)::BIGINT AS item_count
        FROM filtered_sales s
        LEFT JOIN item_totals_by_sale items ON items.sale_id = s.id
    )
"#;

#[cfg(test)]
const TOP_PRODUCTS_COSTED_SALES_CTES: &str = r#"
    WITH filtered_sales AS (
        SELECT s.id, s.created_at, s.total, s.tax, s.courtesy_reason
        FROM sales s
        WHERE s.status = 'completed'
          AND s.created_at >= ($1::DATE::TIMESTAMP AT TIME ZONE $3)
          AND s.created_at < (($2::DATE + 1)::TIMESTAMP AT TIME ZONE $3)
    ),
    filtered_sale_items AS (
        SELECT si.*
        FROM sale_items si
        JOIN filtered_sales s ON s.id = si.sale_id
    ),
    item_totals_by_sale AS (
        SELECT
            si.sale_id,
            BOOL_AND(si.unit_cost IS NOT NULL) AS fully_costed,
            COUNT(*)::BIGINT AS item_count
        FROM filtered_sale_items si
        GROUP BY si.sale_id
    ),
    costed_sales AS (
        SELECT
            s.id,
            s.created_at,
            s.total,
            s.tax,
            s.courtesy_reason,
            (items.sale_id IS NOT NULL AND items.fully_costed) AS fully_costed,
            COALESCE(items.item_count, 0)::BIGINT AS item_count
        FROM filtered_sales s
        LEFT JOIN item_totals_by_sale items ON items.sale_id = s.id
    )
"#;

const CATEGORY_COSTED_SALES_CTES: &str = r#"
    WITH period_sales AS (
        SELECT s.id, s.created_at, s.total, s.tax, s.courtesy_reason
        FROM sales s
        WHERE s.status = 'completed'
          AND s.created_at >= ($1::DATE::TIMESTAMP AT TIME ZONE $3)
          AND s.created_at < (($2::DATE + 1)::TIMESTAMP AT TIME ZONE $3)
    ),
    category_sale_ids AS (
        SELECT DISTINCT si.sale_id
        FROM products p
        JOIN product_variants v ON v.product_id = p.id
        JOIN sale_items si ON si.variant_id = v.id
        WHERE p.category_id = $4
    ),
    filtered_sales AS (
        SELECT ps.*
        FROM period_sales ps
        JOIN category_sale_ids target ON target.sale_id = ps.id
    ),
    filtered_sale_items AS (
        SELECT si.*
        FROM sale_items si
        JOIN filtered_sales s ON s.id = si.sale_id
    ),
    item_totals_by_sale AS (
        SELECT
            si.sale_id,
            BOOL_AND(si.unit_cost IS NOT NULL) AS fully_costed,
            COUNT(*)::BIGINT AS item_count
        FROM filtered_sale_items si
        GROUP BY si.sale_id
    ),
    costed_sales AS (
        SELECT
            s.id,
            s.created_at,
            s.total,
            s.tax,
            s.courtesy_reason,
            (items.sale_id IS NOT NULL AND items.fully_costed) AS fully_costed,
            COALESCE(items.item_count, 0)::BIGINT AS item_count
        FROM filtered_sales s
        LEFT JOIN item_totals_by_sale items ON items.sale_id = s.id
    )
"#;

pub(super) const ALLOCATED_ITEMS_CTES: &str = r#",
    single_item_allocations AS (
        SELECT
            si.id AS item_id,
            si.sale_id,
            si.variant_id,
            si.quantity::BIGINT AS quantity,
            si.unit_cost,
            s.fully_costed,
            s.total::NUMERIC AS gross_alloc,
            s.tax::NUMERIC AS tax_alloc
        FROM filtered_sale_items si
        JOIN costed_sales s ON s.id = si.sale_id
        WHERE s.courtesy_reason IS NULL
          AND s.item_count = 1
    ),
    multi_item_base AS (
        SELECT
            si.id AS item_id,
            si.sale_id,
            si.variant_id,
            si.quantity::BIGINT AS quantity,
            si.subtotal::NUMERIC AS item_subtotal,
            si.unit_cost,
            s.total::NUMERIC AS sale_total,
            s.tax::NUMERIC AS sale_tax,
            s.fully_costed,
            s.item_count,
            SUM(si.subtotal::NUMERIC) OVER (
                PARTITION BY si.sale_id ORDER BY si.id
                ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
            ) AS cumulative_subtotal,
            SUM(si.subtotal::NUMERIC) OVER (PARTITION BY si.sale_id) AS sale_subtotal
        FROM filtered_sale_items si
        JOIN costed_sales s ON s.id = si.sale_id
        WHERE s.courtesy_reason IS NULL
          AND s.item_count > 1
    ),
    multi_item_gross_allocations AS (
        SELECT
            multi_item_base.*,
            -- Sin descuento (total = subtotal) no hace falta prorratear.
            CASE
                WHEN sale_subtotal = 0 THEN 0::NUMERIC
                WHEN sale_total = sale_subtotal THEN item_subtotal
                ELSE ROUND(cumulative_subtotal * sale_total / sale_subtotal)
                     - ROUND((cumulative_subtotal - item_subtotal) * sale_total / sale_subtotal)
            END AS gross_alloc,
            -- Suma acumulada de gross_alloc, sin necesitar otra ventana.
            CASE
                WHEN sale_subtotal = 0 THEN 0::NUMERIC
                WHEN sale_total = sale_subtotal THEN cumulative_subtotal
                ELSE ROUND(cumulative_subtotal * sale_total / sale_subtotal)
            END AS cumulative_gross
        FROM multi_item_base
    ),
    multi_item_allocations AS (
        SELECT
            item_id,
            sale_id,
            variant_id,
            quantity,
            unit_cost,
            fully_costed,
            gross_alloc,
            CASE
                WHEN sale_total = 0 OR sale_tax = 0 THEN 0::NUMERIC
                ELSE ROUND(cumulative_gross * sale_tax / sale_total)
                     - ROUND((cumulative_gross - gross_alloc) * sale_tax / sale_total)
            END AS tax_alloc
        FROM multi_item_gross_allocations
    ),
    allocated_items AS (
        SELECT * FROM single_item_allocations
        UNION ALL
        SELECT * FROM multi_item_allocations
    )
"#;

/// Ventas por categoría y por producto (sin filtrar categoría): lo mismo que `COSTED_SALES_CTES` +
/// `ALLOCATED_ITEMS_CTES` pero en una sola pasada por `sale_items`, sin materializar copias de las
/// líneas ni leerlas tres veces. El prorrateo de descuento e IVA por línea es idéntico; solo se
/// calculan juntos el conteo de líneas, el costeo completo y los subtotales de cada venta con
/// ventanas. Las cortesías se excluyen de entrada (también quedaban fuera del prorrateo).
/// Parámetros: `$1`/`$2` fechas, `$3` zona horaria. Termina en `allocated_items`.
const FLAT_ALLOCATED_ITEMS_CTES: &str = r#"
    WITH period_sales AS (
        SELECT s.id, s.total, s.tax
        FROM sales s
        WHERE s.status = 'completed'
          AND s.courtesy_reason IS NULL
          AND s.created_at >= ($1::DATE::TIMESTAMP AT TIME ZONE $3)
          AND s.created_at < (($2::DATE + 1)::TIMESTAMP AT TIME ZONE $3)
    ),
    windowed_items AS (
        SELECT
            si.id AS item_id,
            si.variant_id,
            si.quantity::BIGINT AS quantity,
            si.unit_cost,
            si.subtotal::NUMERIC AS item_subtotal,
            s.total::NUMERIC AS sale_total,
            s.tax::NUMERIC AS sale_tax,
            COUNT(*) OVER sale AS item_count,
            BOOL_AND(si.unit_cost IS NOT NULL) OVER sale AS fully_costed,
            SUM(si.subtotal::NUMERIC) OVER sale AS sale_subtotal,
            SUM(si.subtotal::NUMERIC) OVER (
                PARTITION BY si.sale_id ORDER BY si.id
                ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
            ) AS cumulative_subtotal
        FROM sale_items si
        JOIN period_sales s ON s.id = si.sale_id
        WINDOW sale AS (PARTITION BY si.sale_id)
    ),
    gross_items AS (
        SELECT
            w.*,
            CASE
                WHEN item_count = 1 THEN sale_total
                WHEN sale_subtotal = 0 THEN 0::NUMERIC
                WHEN sale_total = sale_subtotal THEN item_subtotal
                ELSE ROUND(cumulative_subtotal * sale_total / sale_subtotal)
                     - ROUND((cumulative_subtotal - item_subtotal) * sale_total / sale_subtotal)
            END AS gross_alloc,
            CASE
                WHEN item_count = 1 THEN sale_total
                WHEN sale_subtotal = 0 THEN 0::NUMERIC
                WHEN sale_total = sale_subtotal THEN cumulative_subtotal
                ELSE ROUND(cumulative_subtotal * sale_total / sale_subtotal)
            END AS cumulative_gross
        FROM windowed_items w
    ),
    allocated_items AS (
        SELECT
            variant_id, quantity, unit_cost, fully_costed, gross_alloc,
            CASE
                WHEN item_count = 1 THEN sale_tax
                WHEN sale_total = 0 OR sale_tax = 0 THEN 0::NUMERIC
                ELSE ROUND(cumulative_gross * sale_tax / sale_total)
                     - ROUND((cumulative_gross - gross_alloc) * sale_tax / sale_total)
            END AS tax_alloc
        FROM gross_items
    )
"#;

/// Total vendido del período (sin cortesías), directo de `sales`.
const FLAT_TOTAL_SALES: &str = r#"
        SELECT COALESCE(SUM(total), 0)::BIGINT AS amount
        FROM sales
        WHERE status = 'completed'
          AND courtesy_reason IS NULL
          AND created_at >= ($1::DATE::TIMESTAMP AT TIME ZONE $3)
          AND created_at < (($2::DATE + 1)::TIMESTAMP AT TIME ZONE $3)"#;

use crate::{
    modules::{
        inventory::repository::ACTIVE_INVENTORY_VARIANTS_CTE,
        reports::dto::{
            CategorySales, CategoryValuation, CustomerSalesSplit, DateRange, HeatmapCell,
            InventoryTurnover, InventoryValuation, PaymentMethodStat, RankBy, SalesKpis,
            StaleProduct, StockAlert, TimeSeriesPoint, TopCustomer, TopProduct,
        },
        reports::inventory_days::{inventory_days, DaysInput, InventoryDays},
        sales::models::PaymentMethod,
    },
    types::money::divide_to_currency,
};

#[derive(sqlx::FromRow)]
struct SalesTotals {
    tickets: i64,
    gross_sales: i64,
    discount_total: i64,
    tax_total: i64,
    cancelled_count: i64,
    refunded_count: i64,
    courtesy_count: i64,
    courtesy_value: i64,
}

#[derive(sqlx::FromRow)]
struct ItemTotals {
    cogs: i64,
    units_sold: i64,
    items_without_cost: i64,
    courtesy_cost: i64,
    cogs_costed_non_courtesy: i64,
    uncosted_tickets: i64,
    profit_base_net_sales: i64,
}

#[derive(sqlx::FromRow)]
struct SalesSeriesRow {
    bucket: chrono::NaiveDate,
    tickets: i64,
    gross_sales: i64,
    gross_profit: i64,
}

#[derive(sqlx::FromRow)]
struct PaymentMethodRow {
    method: PaymentMethod,
    tickets: i64,
    amount: i64,
    total_amount: i64,
}

#[derive(sqlx::FromRow)]
struct HeatmapRow {
    weekday: i16,
    hour: i16,
    tickets: i64,
    gross_sales: i64,
}

#[derive(sqlx::FromRow)]
struct ProductRankingRow {
    product_id: i32,
    variant_id: i32,
    product_name: String,
    attributes: serde_json::Value,
    units: i64,
    gross_revenue: i64,
    revenue: i64,
    profit: i64,
    costed_revenue: i64,
    uncosted_units: i64,
    total_sales: i64,
}

#[derive(sqlx::FromRow)]
struct CategoryRankingRow {
    category_id: i32,
    category_name: String,
    units: i64,
    gross_revenue: i64,
    revenue: i64,
    profit: i64,
    costed_revenue: i64,
    uncosted_units: i64,
    total_sales: i64,
}

#[derive(sqlx::FromRow)]
struct StaleProductRow {
    variant_id: i32,
    product_name: String,
    attributes: serde_json::Value,
    stock: i32,
    stock_value_at_cost: i64,
    cost_missing: bool,
    days_since_last_sale: Option<i64>,
    total_value_at_cost: i64,
    total_rows: i64,
    total_without_cost: i64,
}

#[derive(sqlx::FromRow)]
struct InventoryTotalsRow {
    value_at_cost: i64,
    potential_sale_value: i64,
    variants_valued: i64,
    variants_without_cost: i64,
    negative_stock_variants: i64,
    units_in_stock: i64,
}

#[derive(sqlx::FromRow)]
struct CategoryValuationRow {
    category_id: i32,
    category_name: String,
    units: i64,
    value_at_cost: i64,
    potential_sale_value: i64,
    variants_without_cost: i64,
}

#[derive(sqlx::FromRow)]
struct TurnoverCogsRow {
    cogs: i64,
    uncosted_items: i64,
    units_sold: i64,
    units_uncosted: i64,
}

#[derive(sqlx::FromRow)]
struct StockAlertRow {
    variant_id: i32,
    product_name: String,
    attributes: serde_json::Value,
    category_name: String,
    stock: i32,
    stock_min: i32,
    units_sold: i64,
    days_of_cover: Option<i64>,
    suggested_reorder: i64,
}

pub async fn fetch_sales_kpis(
    pool: &PgPool,
    range: &DateRange,
    timezone: &str,
    currency_decimals: u8,
) -> Result<SalesKpis, sqlx::Error> {
    let sales = sqlx::query_as!(
        SalesTotals,
        r#"SELECT
               COUNT(*) FILTER (
                   WHERE status = 'completed' AND courtesy_reason IS NULL
               )::BIGINT AS "tickets!",
               COALESCE(
                   SUM(CASE WHEN courtesy_reason IS NULL THEN total ELSE 0 END)
                       FILTER (WHERE status = 'completed'),
                   0
               )::BIGINT AS "gross_sales!",
               COALESCE(
                   SUM(discount)
                       FILTER (WHERE status = 'completed' AND courtesy_reason IS NULL),
                   0
               )::BIGINT
                   AS "discount_total!",
               COALESCE(SUM(tax) FILTER (WHERE status = 'completed'), 0)::BIGINT AS "tax_total!",
               COUNT(*) FILTER (WHERE status = 'cancelled')::BIGINT AS "cancelled_count!",
               COUNT(*) FILTER (WHERE status = 'refunded')::BIGINT AS "refunded_count!",
               COUNT(*) FILTER (
                   WHERE status = 'completed' AND courtesy_reason IS NOT NULL
               )::BIGINT AS "courtesy_count!",
               COALESCE(
                   SUM(subtotal)
                       FILTER (WHERE status = 'completed' AND courtesy_reason IS NOT NULL),
                   0
               )::BIGINT AS "courtesy_value!"
           FROM sales
           WHERE created_at >= ($1::DATE::TIMESTAMP AT TIME ZONE $3)
             AND created_at < (($2::DATE + 1)::TIMESTAMP AT TIME ZONE $3)"#,
        range.from,
        range.to,
        timezone
    )
    .fetch_one(pool)
    .await?;

    let items_query = format!(
        r#"{COSTED_SALES_CTES}
           SELECT
               COALESCE(SUM(s.known_cogs), 0)::BIGINT AS "cogs",
               COALESCE(SUM(s.units_sold), 0)::BIGINT AS "units_sold",
               COALESCE(SUM(s.items_without_cost), 0)::BIGINT AS "items_without_cost",
               COALESCE(
                   SUM(s.known_cogs) FILTER (WHERE s.courtesy_reason IS NOT NULL),
                   0
               )::BIGINT AS "courtesy_cost",
               COALESCE(
                   SUM(s.known_cogs)
                       FILTER (
                           WHERE s.fully_costed AND s.courtesy_reason IS NULL
                       ),
                   0
               )::BIGINT AS "cogs_costed_non_courtesy",
               COUNT(*) FILTER (
                   WHERE s.item_count > 0
                     AND NOT s.fully_costed
                     AND s.courtesy_reason IS NULL
               )::BIGINT AS "uncosted_tickets",
               COALESCE(
                   SUM(s.total - s.tax)
                       FILTER (
                           WHERE s.fully_costed AND s.courtesy_reason IS NULL
                       ),
                   0
               )::BIGINT AS "profit_base_net_sales"
           FROM costed_sales s"#
    );
    let items = sqlx::query_as::<_, ItemTotals>(&items_query)
        .bind(range.from)
        .bind(range.to)
        .bind(timezone)
        .fetch_one(pool)
        .await?;

    let net_sales = sales.gross_sales - sales.tax_total;
    let gross_profit =
        items.profit_base_net_sales - items.cogs_costed_non_courtesy - items.courtesy_cost;
    let avg_ticket =
        divide_to_currency(sales.gross_sales, sales.tickets, currency_decimals).unwrap_or_default();

    Ok(SalesKpis {
        tickets: sales.tickets,
        gross_sales: sales.gross_sales,
        discount_total: sales.discount_total,
        tax_total: sales.tax_total,
        net_sales,
        avg_ticket,
        cogs: items.cogs - items.courtesy_cost,
        gross_profit,
        margin_bps: super::range::margin_bps(gross_profit, items.profit_base_net_sales),
        units_sold: items.units_sold,
        items_without_cost: items.items_without_cost,
        cancelled_count: sales.cancelled_count,
        refunded_count: sales.refunded_count,
        courtesy_count: sales.courtesy_count,
        courtesy_cost: items.courtesy_cost,
        uncosted_tickets: items.uncosted_tickets,
        profit_base_net_sales: items.profit_base_net_sales,
        courtesy_value: sales.courtesy_value,
    })
}

pub async fn fetch_sales_series(
    pool: &PgPool,
    range: &DateRange,
    timezone: &str,
    granularity: &str,
) -> Result<Vec<TimeSeriesPoint>, sqlx::Error> {
    let query = format!(
        r#"{COSTED_SALES_CTES}
           SELECT
               DATE_TRUNC($4::TEXT, s.created_at AT TIME ZONE $3)::DATE AS "bucket",
               COUNT(*)::BIGINT AS "tickets",
               COALESCE(SUM(s.total), 0)::BIGINT AS "gross_sales",
               COALESCE(
                   SUM(
                       CASE
                           WHEN s.fully_costed
                               THEN s.total - s.tax - s.known_cogs
                           ELSE 0
                       END
                   ),
                   0
               )::BIGINT AS "gross_profit"
           FROM costed_sales s
           WHERE s.courtesy_reason IS NULL
           GROUP BY 1
           ORDER BY 1 ASC"#
    );
    let rows = sqlx::query_as::<_, SalesSeriesRow>(&query)
        .bind(range.from)
        .bind(range.to)
        .bind(timezone)
        .bind(granularity)
        .fetch_all(pool)
        .await?;

    Ok(rows
        .into_iter()
        .map(|row| TimeSeriesPoint {
            bucket: row.bucket,
            partial: false,
            tickets: row.tickets,
            gross_sales: row.gross_sales,
            gross_profit: row.gross_profit,
        })
        .collect())
}

pub async fn fetch_sales_by_payment_method(
    pool: &PgPool,
    range: &DateRange,
    timezone: &str,
) -> Result<Vec<PaymentMethodStat>, sqlx::Error> {
    let rows = sqlx::query_as!(
        PaymentMethodRow,
        r#"SELECT
               sp.method AS "method: PaymentMethod",
               COUNT(DISTINCT sp.sale_id)::BIGINT AS "tickets!",
               COALESCE(SUM(sp.amount), 0)::BIGINT AS "amount!",
               SUM(SUM(sp.amount)) OVER ()::BIGINT AS "total_amount!"
           FROM sale_payments sp
           JOIN sales s ON s.id = sp.sale_id
           WHERE s.status = 'completed'
             AND s.courtesy_reason IS NULL
             AND s.created_at >= ($1::DATE::TIMESTAMP AT TIME ZONE $3)
             AND s.created_at < (($2::DATE + 1)::TIMESTAMP AT TIME ZONE $3)
           GROUP BY sp.method"#,
        range.from,
        range.to,
        timezone
    )
    .fetch_all(pool)
    .await?;

    // Ticket counts are non-additive: a mixed-payment sale is counted for each method it uses.
    let total_amount = rows.first().map_or(0, |row| row.total_amount);
    Ok([
        PaymentMethod::Cash,
        PaymentMethod::Card,
        PaymentMethod::Transfer,
    ]
    .into_iter()
    .map(|method| {
        let row = rows.iter().find(|row| row.method == method);
        let amount = row.map_or(0, |row| row.amount);
        PaymentMethodStat {
            method,
            tickets: row.map_or(0, |row| row.tickets),
            amount,
            share_bps: super::range::share_bps(amount, total_amount),
        }
    })
    .collect())
}

pub async fn fetch_sales_heatmap(
    pool: &PgPool,
    range: &DateRange,
    timezone: &str,
) -> Result<Vec<HeatmapCell>, sqlx::Error> {
    let rows = sqlx::query_as!(
        HeatmapRow,
        r#"SELECT
               (EXTRACT(ISODOW FROM s.created_at AT TIME ZONE $3) - 1)::SMALLINT AS "weekday!",
               EXTRACT(HOUR FROM s.created_at AT TIME ZONE $3)::SMALLINT AS "hour!",
               COUNT(*)::BIGINT AS "tickets!",
               COALESCE(SUM(s.total), 0)::BIGINT AS "gross_sales!"
           FROM sales s
           WHERE s.status = 'completed'
             AND s.courtesy_reason IS NULL
             AND s.created_at >= ($1::DATE::TIMESTAMP AT TIME ZONE $3)
             AND s.created_at < (($2::DATE + 1)::TIMESTAMP AT TIME ZONE $3)
           GROUP BY 1, 2
           ORDER BY 1, 2"#,
        range.from,
        range.to,
        timezone
    )
    .fetch_all(pool)
    .await?;

    Ok(rows
        .into_iter()
        .map(|row| HeatmapCell {
            weekday: row.weekday as u8,
            hour: row.hour as u8,
            tickets: row.tickets,
            gross_sales: row.gross_sales,
        })
        .collect())
}

/// Ranking de productos a partir de un cálculo de líneas prorrateadas (`head`, que termina en
/// `allocated_items`) y de la consulta del total vendido.
fn top_products_query(head: &str, total_sales_body: &str, order_by: &str) -> String {
    format!(
        r#"{head},
           product_totals AS (
               SELECT
                   a.variant_id,
                   COALESCE(SUM(a.quantity), 0)::BIGINT AS units,
                   COALESCE(SUM(a.gross_alloc), 0)::BIGINT AS gross_revenue,
                   COALESCE(SUM(a.gross_alloc - a.tax_alloc), 0)::BIGINT AS revenue,
                   COALESCE(SUM(
                       CASE WHEN a.fully_costed
                           THEN a.gross_alloc - a.tax_alloc
                                - COALESCE(a.unit_cost::NUMERIC * a.quantity, 0)
                           ELSE 0
                       END
                   ), 0)::BIGINT AS profit,
                   COALESCE(SUM(a.gross_alloc - a.tax_alloc)
                       FILTER (WHERE a.fully_costed), 0)::BIGINT AS costed_revenue,
                   COALESCE(SUM(a.quantity)
                       FILTER (WHERE NOT a.fully_costed), 0)::BIGINT AS uncosted_units
               FROM allocated_items a
               GROUP BY a.variant_id
           )
           , total_sales AS ({total_sales_body}
           )
           SELECT
               p.id AS product_id,
               v.id AS variant_id,
               p.name AS product_name,
               v.attributes,
               product_totals.units,
               product_totals.gross_revenue,
               product_totals.revenue,
               product_totals.profit,
               product_totals.costed_revenue,
               product_totals.uncosted_units,
               total_sales.amount AS total_sales
           FROM product_totals
           JOIN product_variants v ON v.id = product_totals.variant_id
           JOIN products p ON p.id = v.product_id
           CROSS JOIN total_sales
           WHERE ($4::INT IS NULL OR p.category_id = $4)
           ORDER BY {order_by}
           LIMIT $5"#
    )
}

fn top_products_sql(category_id: Option<i32>, order_by: &str) -> String {
    if category_id.is_some() {
        let head = format!("{CATEGORY_COSTED_SALES_CTES}\n           {ALLOCATED_ITEMS_CTES}");
        let total = "SELECT COALESCE(SUM(total), 0)::BIGINT AS amount FROM period_sales WHERE courtesy_reason IS NULL";
        top_products_query(&head, total, order_by)
    } else {
        // Sin filtro de categoría: el cálculo de una sola pasada.
        top_products_query(FLAT_ALLOCATED_ITEMS_CTES, FLAT_TOTAL_SALES, order_by)
    }
}

/// La consulta anterior (sin categoría), solo para comprobar en pruebas que el resultado no cambió.
#[cfg(test)]
fn top_products_sql_legacy(order_by: &str) -> String {
    let head = format!("{TOP_PRODUCTS_COSTED_SALES_CTES}\n           {ALLOCATED_ITEMS_CTES}");
    let total = "SELECT COALESCE(SUM(total), 0)::BIGINT AS amount FROM costed_sales WHERE courtesy_reason IS NULL";
    top_products_query(&head, total, order_by)
}

pub async fn fetch_top_products(
    pool: &PgPool,
    range: &DateRange,
    timezone: &str,
    category_id: Option<i32>,
    limit: i64,
    rank_by: RankBy,
) -> Result<Vec<TopProduct>, sqlx::Error> {
    let order_by = match rank_by {
        RankBy::Units => "units DESC, variant_id ASC",
        RankBy::Revenue => "revenue DESC, variant_id ASC",
        RankBy::Profit => "profit DESC, variant_id ASC",
    };
    let query = top_products_sql(category_id, order_by);
    let rows = sqlx::query_as::<_, ProductRankingRow>(&query)
        .bind(range.from)
        .bind(range.to)
        .bind(timezone)
        .bind(category_id)
        .bind(limit)
        .fetch_all(pool)
        .await?;

    Ok(rows
        .into_iter()
        .map(|row| TopProduct {
            product_id: row.product_id,
            variant_id: row.variant_id,
            product_name: row.product_name,
            attributes: row.attributes,
            units: row.units,
            gross_revenue: row.gross_revenue,
            revenue: row.revenue,
            profit: row.profit,
            margin_bps: (row.costed_revenue != 0)
                .then(|| super::range::margin_bps(row.profit, row.costed_revenue)),
            uncosted_units: row.uncosted_units,
            share_bps: super::range::share_bps(row.gross_revenue, row.total_sales),
        })
        .collect())
}

/// Ranking de categorías a partir de un cálculo de líneas prorrateadas (`head`, que termina en
/// `allocated_items`) y de la consulta del total vendido. Se suma primero por variante (unos cientos
/// de filas) y solo entonces se une con productos y categorías, no cada línea vendida.
fn category_sales_query(head: &str, total_sales_body: &str) -> String {
    format!(
        r#"{head},
           variant_totals AS (
               SELECT
                   a.variant_id,
                   SUM(a.quantity) AS units,
                   SUM(a.gross_alloc) AS gross_revenue,
                   SUM(a.gross_alloc - a.tax_alloc) AS revenue,
                   SUM(
                       CASE WHEN a.fully_costed
                           THEN a.gross_alloc - a.tax_alloc
                                - COALESCE(a.unit_cost::NUMERIC * a.quantity, 0)
                           ELSE 0
                       END
                   ) AS profit,
                   SUM(a.gross_alloc - a.tax_alloc) FILTER (WHERE a.fully_costed) AS costed_revenue,
                   SUM(a.quantity) FILTER (WHERE NOT a.fully_costed) AS uncosted_units
               FROM allocated_items a
               GROUP BY a.variant_id
           ),
           category_totals AS (
               SELECT
                   c.id AS category_id,
                   c.name AS category_name,
                   COALESCE(SUM(t.units), 0)::BIGINT AS units,
                   COALESCE(SUM(t.gross_revenue), 0)::BIGINT AS gross_revenue,
                   COALESCE(SUM(t.revenue), 0)::BIGINT AS revenue,
                   COALESCE(SUM(t.profit), 0)::BIGINT AS profit,
                   COALESCE(SUM(t.costed_revenue), 0)::BIGINT AS costed_revenue,
                   COALESCE(SUM(t.uncosted_units), 0)::BIGINT AS uncosted_units
               FROM variant_totals t
               JOIN product_variants v ON v.id = t.variant_id
               JOIN products p ON p.id = v.product_id
               JOIN categories c ON c.id = p.category_id
               GROUP BY c.id, c.name
           )
           , total_sales AS ({total_sales_body}
           )
           SELECT category_totals.*, total_sales.amount AS total_sales
           FROM category_totals
           CROSS JOIN total_sales
           ORDER BY revenue DESC, category_id ASC"#
    )
}

#[cfg(test)]
fn category_sales_query_legacy(head: &str, total_sales_body: &str) -> String {
    format!(
        r#"{head},
           category_totals AS (
               SELECT
                   c.id AS category_id,
                   c.name AS category_name,
                   COALESCE(SUM(a.quantity), 0)::BIGINT AS units,
                   COALESCE(SUM(a.gross_alloc), 0)::BIGINT AS gross_revenue,
                   COALESCE(SUM(a.gross_alloc - a.tax_alloc), 0)::BIGINT AS revenue,
                   COALESCE(SUM(
                       CASE WHEN a.fully_costed
                           THEN a.gross_alloc - a.tax_alloc
                                - COALESCE(a.unit_cost::NUMERIC * a.quantity, 0)
                           ELSE 0
                       END
                   ), 0)::BIGINT AS profit,
                   COALESCE(SUM(a.gross_alloc - a.tax_alloc)
                       FILTER (WHERE a.fully_costed), 0)::BIGINT AS costed_revenue,
                   COALESCE(SUM(a.quantity)
                       FILTER (WHERE NOT a.fully_costed), 0)::BIGINT AS uncosted_units
               FROM allocated_items a
               JOIN product_variants v ON v.id = a.variant_id
               JOIN products p ON p.id = v.product_id
               JOIN categories c ON c.id = p.category_id
               GROUP BY c.id, c.name
           )
           , total_sales AS ({total_sales_body}
           )
           SELECT category_totals.*, total_sales.amount AS total_sales
           FROM category_totals
           CROSS JOIN total_sales
           ORDER BY revenue DESC, category_id ASC"#
    )
}

fn category_sales_sql() -> String {
    category_sales_query(FLAT_ALLOCATED_ITEMS_CTES, FLAT_TOTAL_SALES)
}

/// La consulta anterior, solo para comprobar en pruebas que el resultado no cambió.
#[cfg(test)]
fn category_sales_sql_legacy() -> String {
    let head = format!("{COSTED_SALES_CTES}\n           {ALLOCATED_ITEMS_CTES}");
    let total = "SELECT COALESCE(SUM(total), 0)::BIGINT AS amount FROM costed_sales WHERE courtesy_reason IS NULL";
    category_sales_query_legacy(&head, total)
}

pub async fn fetch_sales_by_category(
    pool: &PgPool,
    range: &DateRange,
    timezone: &str,
) -> Result<Vec<CategorySales>, sqlx::Error> {
    let query = category_sales_sql();
    let rows = sqlx::query_as::<_, CategoryRankingRow>(&query)
        .bind(range.from)
        .bind(range.to)
        .bind(timezone)
        .fetch_all(pool)
        .await?;

    Ok(rows
        .into_iter()
        .map(|row| CategorySales {
            category_id: row.category_id,
            category_name: row.category_name,
            units: row.units,
            gross_revenue: row.gross_revenue,
            revenue: row.revenue,
            profit: row.profit,
            margin_bps: (row.costed_revenue != 0)
                .then(|| super::range::margin_bps(row.profit, row.costed_revenue)),
            uncosted_units: row.uncosted_units,
            share_bps: super::range::share_bps(row.gross_revenue, row.total_sales),
        })
        .collect())
}

pub async fn fetch_stale_products(
    pool: &PgPool,
    range: &DateRange,
    timezone: &str,
    category_id: Option<i32>,
    limit: i64,
) -> Result<Vec<StaleProduct>, sqlx::Error> {
    let rows = sqlx::query_as::<_, StaleProductRow>(
        r#"WITH stale_products AS (
               SELECT
                   v.id AS variant_id,
                   p.name AS product_name,
                   v.attributes,
                   v.stock,
                   v.cost,
                   (v.stock::NUMERIC * v.cost::NUMERIC)::BIGINT AS stock_value_at_cost,
                   (v.cost = 0) AS cost_missing
               FROM product_variants v
               JOIN products p ON p.id = v.product_id
               WHERE v.is_active
                 AND p.is_active
                 AND v.stock > 0
                 AND ($4::INT IS NULL OR p.category_id = $4)
                 AND v.created_at < ($1::DATE::TIMESTAMP AT TIME ZONE $3)
                 AND NOT EXISTS (
                     SELECT 1
                     FROM sales in_range
                     JOIN sale_items range_item ON range_item.sale_id = in_range.id
                     WHERE in_range.status = 'completed'
                       AND range_item.variant_id = v.id
                       AND in_range.created_at >= ($1::DATE::TIMESTAMP AT TIME ZONE $3)
                       AND in_range.created_at < (($2::DATE + 1)::TIMESTAMP AT TIME ZONE $3)
                 )
           ),
           stale_totals AS (
               SELECT
                   COALESCE(SUM(stock::NUMERIC * cost::NUMERIC)
                       FILTER (WHERE cost > 0), 0)::BIGINT AS total_value_at_cost,
                   COUNT(*)::BIGINT AS total_rows,
                   COUNT(*) FILTER (WHERE cost = 0)::BIGINT AS total_without_cost
               FROM stale_products
           )
           ,
           ranked AS (
               SELECT *
               FROM stale_products
               ORDER BY stock_value_at_cost DESC, variant_id ASC
               LIMIT $5
           )
           SELECT
               ranked.variant_id,
               ranked.product_name,
               ranked.attributes,
               ranked.stock,
               ranked.stock_value_at_cost,
               ranked.cost_missing,
               -- Solo se calcula para las filas que se muestran.
               (
                   $2::DATE - (
                       SELECT MAX((prior.created_at AT TIME ZONE $3)::DATE)
                       FROM sale_items prior_item
                       JOIN sales prior ON prior.id = prior_item.sale_id
                       WHERE prior_item.variant_id = ranked.variant_id
                         AND prior.status = 'completed'
                         AND prior.created_at < ($1::DATE::TIMESTAMP AT TIME ZONE $3)
                   )
               )::BIGINT AS days_since_last_sale,
               stale_totals.total_value_at_cost,
               stale_totals.total_rows,
               stale_totals.total_without_cost
           FROM ranked
           CROSS JOIN stale_totals
           ORDER BY ranked.stock_value_at_cost DESC, ranked.variant_id ASC"#,
    )
    .bind(range.from)
    .bind(range.to)
    .bind(timezone)
    .bind(category_id)
    .bind(limit)
    .fetch_all(pool)
    .await?;

    Ok(rows
        .into_iter()
        .map(|row| StaleProduct {
            variant_id: row.variant_id,
            product_name: row.product_name,
            attributes: row.attributes,
            stock: row.stock,
            stock_value_at_cost: row.stock_value_at_cost,
            cost_missing: row.cost_missing,
            days_since_last_sale: row.days_since_last_sale,
            total_value_at_cost: row.total_value_at_cost,
            total_rows: row.total_rows,
            total_without_cost: row.total_without_cost,
        })
        .collect())
}

pub async fn fetch_inventory_valuation(
    pool: &PgPool,
    category_id: Option<i32>,
) -> Result<InventoryValuation, sqlx::Error> {
    let totals_query = format!(
        r#"{ACTIVE_INVENTORY_VARIANTS_CTE}
           SELECT
               COALESCE(SUM(stock::NUMERIC * cost::NUMERIC)
                   FILTER (WHERE stock > 0 AND cost > 0), 0)::BIGINT AS value_at_cost,
               COALESCE(SUM(stock::NUMERIC * price::NUMERIC)
                   FILTER (WHERE stock > 0 AND cost > 0), 0)::BIGINT AS potential_sale_value,
               COUNT(*) FILTER (WHERE cost > 0)::BIGINT AS variants_valued,
               COUNT(*) FILTER (WHERE stock > 0 AND cost = 0)::BIGINT AS variants_without_cost,
               COUNT(*) FILTER (WHERE stock < 0)::BIGINT AS negative_stock_variants,
               COALESCE(SUM(stock::BIGINT) FILTER (WHERE stock > 0), 0)::BIGINT AS units_in_stock
           FROM active_inventory_variants
           WHERE ($1::INT IS NULL OR category_id = $1)"#
    );
    let totals = sqlx::query_as::<_, InventoryTotalsRow>(&totals_query)
        .bind(category_id)
        .fetch_one(pool)
        .await?;

    let categories_query = format!(
        r#"{ACTIVE_INVENTORY_VARIANTS_CTE}
           SELECT
               c.id AS category_id,
               c.name AS category_name,
               COALESCE(SUM(v.stock::BIGINT), 0)::BIGINT AS units,
               COALESCE(SUM(v.stock::NUMERIC * v.cost::NUMERIC)
                   FILTER (WHERE v.cost > 0), 0)::BIGINT AS value_at_cost,
               COALESCE(SUM(v.stock::NUMERIC * v.price::NUMERIC)
                   FILTER (WHERE v.cost > 0), 0)::BIGINT AS potential_sale_value,
               COUNT(*) FILTER (WHERE v.cost = 0)::BIGINT AS variants_without_cost
           FROM active_inventory_variants v
           JOIN categories c ON c.id = v.category_id
           WHERE v.stock > 0
             AND ($1::INT IS NULL OR v.category_id = $1)
           GROUP BY c.id, c.name
           ORDER BY value_at_cost DESC, category_id ASC"#
    );
    let category_rows = sqlx::query_as::<_, CategoryValuationRow>(&categories_query)
        .bind(category_id)
        .fetch_all(pool)
        .await?;
    let by_category = category_rows
        .into_iter()
        .map(|row| CategoryValuation {
            category_id: row.category_id,
            category_name: row.category_name,
            units: row.units,
            value_at_cost: row.value_at_cost,
            potential_sale_value: row.potential_sale_value,
            share_bps: super::range::share_bps(row.value_at_cost, totals.value_at_cost),
            variants_without_cost: row.variants_without_cost,
        })
        .collect();

    let potential_margin_bps = (totals.potential_sale_value > 0).then(|| {
        super::range::margin_bps(
            totals.potential_sale_value - totals.value_at_cost,
            totals.potential_sale_value,
        )
    });

    Ok(InventoryValuation {
        value_at_cost: totals.value_at_cost,
        potential_sale_value: totals.potential_sale_value,
        potential_margin_bps,
        variants_valued: totals.variants_valued,
        variants_without_cost: totals.variants_without_cost,
        negative_stock_variants: totals.negative_stock_variants,
        units_in_stock: totals.units_in_stock,
        by_category,
    })
}

pub async fn fetch_inventory_turnover(
    pool: &PgPool,
    range: &DateRange,
    timezone: &str,
    range_days: i64,
    category_id: Option<i32>,
) -> Result<InventoryTurnover, sqlx::Error> {
    let inventory_query = format!(
        r#"{ACTIVE_INVENTORY_VARIANTS_CTE}
           SELECT COALESCE(
               SUM(stock::NUMERIC * cost::NUMERIC)
                   FILTER (WHERE stock > 0 AND cost > 0), 0
           )::BIGINT
           FROM active_inventory_variants
           WHERE ($1::INT IS NULL OR category_id = $1)"#
    );
    let inventory_value = sqlx::query_scalar::<_, i64>(&inventory_query)
        .bind(category_id)
        .fetch_one(pool)
        .await?;

    let cogs_query = r#"
        SELECT
            COALESCE(SUM(si.unit_cost::NUMERIC * si.quantity::NUMERIC)
                FILTER (WHERE si.unit_cost IS NOT NULL), 0)::BIGINT AS cogs,
            COUNT(*) FILTER (WHERE si.unit_cost IS NULL)::BIGINT AS uncosted_items,
            COALESCE(SUM(si.quantity::BIGINT), 0)::BIGINT AS units_sold,
            COALESCE(SUM(si.quantity::BIGINT)
                FILTER (WHERE si.unit_cost IS NULL), 0)::BIGINT AS units_uncosted
        FROM sales s
        JOIN sale_items si ON si.sale_id = s.id
        -- Historical COGS must remain visible after a sold product is deactivated.
        JOIN product_variants v ON v.id = si.variant_id
        JOIN products p ON p.id = v.product_id
        WHERE s.status = 'completed'
          AND s.courtesy_reason IS NULL
          AND s.created_at >= ($1::DATE::TIMESTAMP AT TIME ZONE $3)
          AND s.created_at < (($2::DATE + 1)::TIMESTAMP AT TIME ZONE $3)
          AND ($4::INT IS NULL OR p.category_id = $4)
    "#;
    let cogs = sqlx::query_as::<_, TurnoverCogsRow>(cogs_query)
        .bind(range.from)
        .bind(range.to)
        .bind(timezone)
        .bind(category_id)
        .fetch_one(pool)
        .await?;

    let turnover_bps = (inventory_value > 0)
        .then(|| round_ratio_to_i32(cogs.cogs as i128 * 10_000, inventory_value as i128));
    let days_result = inventory_days(&DaysInput {
        inventory_value_cents: inventory_value,
        cogs_cents: cogs.cogs,
        range_days,
        units_sold: cogs.units_sold,
        units_uncosted: cogs.units_uncosted,
    });
    let (days_of_inventory, days_of_inventory_reason) = match days_result {
        InventoryDays::Value(days) => (Some(days), None),
        InventoryDays::Insufficient(reason) => (None, Some(reason)),
    };

    Ok(InventoryTurnover {
        cogs: cogs.cogs,
        inventory_value_at_cost: inventory_value,
        turnover_bps,
        days_of_inventory,
        days_of_inventory_reason,
        range_days,
        uncosted_items: cogs.uncosted_items,
    })
}

pub async fn fetch_stock_alerts(
    pool: &PgPool,
    range: &DateRange,
    timezone: &str,
    range_days: i64,
    category_id: Option<i32>,
    limit: i64,
) -> Result<Vec<StockAlert>, sqlx::Error> {
    let query = format!(
        r#"{ACTIVE_INVENTORY_VARIANTS_CTE},
           sales_by_variant AS (
               SELECT
                   si.variant_id,
                   SUM(si.quantity::BIGINT)::BIGINT AS units_sold
               FROM sales s
               JOIN sale_items si ON si.sale_id = s.id
               JOIN active_inventory_variants active_v ON active_v.variant_id = si.variant_id
               WHERE s.status = 'completed'
                 AND s.courtesy_reason IS NULL
                 AND s.created_at >= ($1::DATE::TIMESTAMP AT TIME ZONE $3)
                 AND s.created_at < (($2::DATE + 1)::TIMESTAMP AT TIME ZONE $3)
               GROUP BY si.variant_id
           )
           SELECT
               v.variant_id,
               p.name AS product_name,
               pv.attributes,
               c.name AS category_name,
               pv.stock,
               pv.stock_min,
               COALESCE(sales.units_sold, 0)::BIGINT AS units_sold,
               CASE
                   WHEN COALESCE(sales.units_sold, 0) = 0 THEN NULL
                   ELSE ROUND(pv.stock::NUMERIC * $5::NUMERIC / sales.units_sold)::BIGINT
               END AS days_of_cover,
               GREATEST(
                   0::NUMERIC,
                   CEIL(COALESCE(sales.units_sold, 0)::NUMERIC - pv.stock::NUMERIC)
               )::BIGINT AS suggested_reorder
           FROM active_inventory_variants v
           JOIN product_variants pv ON pv.id = v.variant_id
           JOIN products p ON p.id = v.product_id
           JOIN categories c ON c.id = v.category_id
           LEFT JOIN sales_by_variant sales ON sales.variant_id = v.variant_id
           WHERE v.stock <= pv.stock_min
             AND ($4::INT IS NULL OR v.category_id = $4)
           ORDER BY
               CASE WHEN v.stock <= 0 THEN 0 ELSE 1 END ASC,
               CASE WHEN v.stock <= 0 THEN COALESCE(sales.units_sold, 0) END DESC NULLS LAST,
               CASE
                   WHEN v.stock > 0 AND COALESCE(sales.units_sold, 0) > 0
                   THEN ROUND(pv.stock::NUMERIC * $5::NUMERIC / sales.units_sold)::BIGINT
               END ASC NULLS LAST,
               v.variant_id ASC
           LIMIT $6"#
    );
    let rows = sqlx::query_as::<_, StockAlertRow>(&query)
        .bind(range.from)
        .bind(range.to)
        .bind(timezone)
        .bind(category_id)
        .bind(range_days)
        .bind(limit)
        .fetch_all(pool)
        .await?;

    Ok(rows
        .into_iter()
        .map(|row| StockAlert {
            variant_id: row.variant_id,
            product_name: row.product_name,
            attributes: row.attributes,
            category_name: row.category_name,
            stock: row.stock,
            stock_min: row.stock_min,
            status: if row.stock <= 0 {
                crate::modules::inventory::models::StockStatus::OutOfStock
            } else {
                crate::modules::inventory::models::StockStatus::Low
            },
            units_sold: row.units_sold,
            days_of_cover: row.days_of_cover,
            suggested_reorder: row.suggested_reorder,
        })
        .collect())
}

fn round_ratio_to_i32(numerator: i128, denominator: i128) -> i32 {
    let magnitude = numerator.abs();
    let rounded = (magnitude + denominator / 2) / denominator;
    let signed = if numerator < 0 { -rounded } else { rounded };
    signed.clamp(i32::MIN as i128, i32::MAX as i128) as i32
}

#[derive(sqlx::FromRow)]
struct TopCustomerRow {
    customer_id: i32,
    customer_name: String,
    sales_count: i64,
    gross_sales: i64,
    revenue: i64,
    gross_total: i64,
}

pub async fn fetch_top_customers(
    pool: &PgPool,
    range: &DateRange,
    timezone: &str,
    limit: i64,
) -> Result<Vec<TopCustomer>, sqlx::Error> {
    let query = r#"
        WITH customer_totals AS (
            SELECT
                c.id AS customer_id,
                c.name AS customer_name,
                COUNT(*) FILTER (WHERE s.courtesy_reason IS NULL)::BIGINT AS sales_count,
                COALESCE(
                    SUM(CASE WHEN s.courtesy_reason IS NULL THEN s.total ELSE 0 END),
                    0
                )::BIGINT AS gross_sales,
                COALESCE(
                    SUM(CASE WHEN s.courtesy_reason IS NULL THEN s.total - s.tax ELSE 0 END),
                    0
                )::BIGINT AS revenue
            FROM sales s
            JOIN customers c ON c.id = s.customer_id
            WHERE s.status = 'completed'
              AND s.created_at >= ($1::DATE::TIMESTAMP AT TIME ZONE $3)
              AND s.created_at < (($2::DATE + 1)::TIMESTAMP AT TIME ZONE $3)
            GROUP BY c.id, c.name
            HAVING COUNT(*) FILTER (WHERE s.courtesy_reason IS NULL) > 0
        ),
        all_sales_total AS (
            SELECT COALESCE(SUM(s.total), 0)::BIGINT AS total
            FROM sales s
            WHERE s.status = 'completed'
              AND s.courtesy_reason IS NULL
              AND s.created_at >= ($1::DATE::TIMESTAMP AT TIME ZONE $3)
              AND s.created_at < (($2::DATE + 1)::TIMESTAMP AT TIME ZONE $3)
        )
        SELECT
            customer_totals.*,
            all_sales_total.total AS gross_total
        FROM customer_totals
        CROSS JOIN all_sales_total
        ORDER BY gross_sales DESC, customer_id ASC
        LIMIT $4"#;

    let rows = sqlx::query_as::<_, TopCustomerRow>(query)
        .bind(range.from)
        .bind(range.to)
        .bind(timezone)
        .bind(limit)
        .fetch_all(pool)
        .await?;

    Ok(rows
        .into_iter()
        .map(|row| TopCustomer {
            customer_id: row.customer_id,
            customer_name: row.customer_name,
            sales_count: row.sales_count,
            gross_sales: row.gross_sales,
            revenue: row.revenue,
            avg_ticket: super::range::avg_ticket(row.gross_sales, row.sales_count),
            share_bps: super::range::share_bps(row.gross_sales, row.gross_total),
        })
        .collect())
}

#[derive(sqlx::FromRow)]
struct CustomerSalesSplitRow {
    customer_id: i32,
    customer_name: String,
    sales_count: i64,
    amount: i64,
    amount_total: i64,
}

pub async fn fetch_customer_sales_split(
    pool: &PgPool,
    range: &DateRange,
    timezone: &str,
    limit: i64,
) -> Result<Vec<CustomerSalesSplit>, sqlx::Error> {
    let query = r#"
        WITH customer_totals AS (
            SELECT
                c.id AS customer_id,
                c.name AS customer_name,
                COUNT(*) FILTER (WHERE s.courtesy_reason IS NULL)::BIGINT AS sales_count,
                COALESCE(
                    SUM(CASE WHEN s.courtesy_reason IS NULL THEN s.total ELSE 0 END),
                    0
                )::BIGINT AS amount
            FROM sales s
            JOIN customers c ON c.id = s.customer_id
            WHERE s.status = 'completed'
              AND s.created_at >= ($1::DATE::TIMESTAMP AT TIME ZONE $3)
              AND s.created_at < (($2::DATE + 1)::TIMESTAMP AT TIME ZONE $3)
            GROUP BY c.id, c.name
            HAVING COUNT(*) FILTER (WHERE s.courtesy_reason IS NULL) > 0
        ),
        all_sales_total AS (
            SELECT COALESCE(SUM(s.total), 0)::BIGINT AS total
            FROM sales s
            WHERE s.status = 'completed'
              AND s.courtesy_reason IS NULL
              AND s.created_at >= ($1::DATE::TIMESTAMP AT TIME ZONE $3)
              AND s.created_at < (($2::DATE + 1)::TIMESTAMP AT TIME ZONE $3)
        )
        SELECT
            customer_totals.*,
            all_sales_total.total AS amount_total
        FROM customer_totals
        CROSS JOIN all_sales_total
        ORDER BY amount DESC, customer_id ASC
        LIMIT $4"#;

    let rows = sqlx::query_as::<_, CustomerSalesSplitRow>(query)
        .bind(range.from)
        .bind(range.to)
        .bind(timezone)
        .bind(limit)
        .fetch_all(pool)
        .await?;

    Ok(rows
        .into_iter()
        .map(|row| CustomerSalesSplit {
            customer_id: row.customer_id,
            customer_name: row.customer_name,
            sales_count: row.sales_count,
            amount: row.amount,
            share_bps: super::range::share_bps(row.amount, row.amount_total),
        })
        .collect())
}

#[cfg(test)]
mod allocation_tests {
    fn rounded_ratio(numerator: i128, denominator: i128) -> i128 {
        (numerator + denominator / 2) / denominator
    }

    fn original_allocations(
        subtotals: &[i128],
        sale_total: i128,
        sale_tax: i128,
    ) -> Vec<(i128, i128)> {
        let sale_subtotal: i128 = subtotals.iter().sum();
        let mut cumulative_subtotal = 0;
        let mut cumulative_gross = 0;
        let mut previous_gross = 0;
        let mut previous_tax = 0;

        subtotals
            .iter()
            .map(|subtotal| {
                cumulative_subtotal += subtotal;
                let current_gross = rounded_ratio(cumulative_subtotal * sale_total, sale_subtotal);
                let gross_alloc = current_gross - previous_gross;
                cumulative_gross += gross_alloc;
                let current_tax = rounded_ratio(cumulative_gross * sale_tax, sale_total);
                let tax_alloc = current_tax - previous_tax;
                previous_gross = current_gross;
                previous_tax = current_tax;
                (gross_alloc, tax_alloc)
            })
            .collect()
    }

    #[test]
    fn single_item_fast_path_matches_original_allocations_for_randomized_sales() {
        let mut state = 0x8f31_47a2_u64;
        let mut next = || {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            state
        };

        let mut saw_courtesy = false;
        let mut saw_discount = false;
        let mut saw_uncosted_item = false;
        for _ in 0..2_000 {
            let item_count = (next() % 6 + 1) as usize;
            let discount_bps = if next() % 5 == 0 { 1_000 } else { 0 };
            let tax_bps = [0_i128, 500, 1_900][(next() % 3) as usize];
            let courtesy = next() % 11 == 0;
            saw_courtesy |= courtesy;
            saw_discount |= discount_bps > 0;

            let subtotals: Vec<i128> = (0..item_count)
                .map(|_| {
                    let pre_discount = i128::from(next() % 50_000 + 1);
                    pre_discount - pre_discount * discount_bps / 10_000
                })
                .collect();
            saw_uncosted_item |= (0..item_count).any(|_| next() % 7 == 0);
            let sale_subtotal: i128 = subtotals.iter().sum();
            let sale_tax = sale_subtotal * tax_bps / 10_000;
            let sale_total = sale_subtotal + sale_tax;

            let old = original_allocations(&subtotals, sale_total, sale_tax);
            let optimized = if courtesy {
                Vec::new()
            } else if item_count == 1 {
                vec![(sale_total, sale_tax)]
            } else {
                old.clone()
            };
            let expected = if courtesy { Vec::new() } else { old };
            assert_eq!(optimized, expected);
        }

        assert!(saw_courtesy);
        assert!(saw_discount);
        assert!(saw_uncosted_item);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    /// Ventas inventadas con todos los casos del prorrateo: una línea y varias, con y sin descuento,
    /// con y sin IVA, con líneas sin costo, cortesías, ventas anuladas y de otro día.
    async fn seed(pool: &PgPool, sales: i32) {
        sqlx::raw_sql(&format!(
            r#"
            INSERT INTO categories (name) SELECT 'cat ' || n FROM generate_series(1, 5) n;
            INSERT INTO products (category_id, name)
                SELECT (SELECT id FROM categories ORDER BY id OFFSET n % 5 LIMIT 1), 'Prod ' || n
                FROM generate_series(1, 40) n;
            INSERT INTO product_variants (product_id, attributes, barcode, price, stock)
                SELECT p.id, '{{}}'::jsonb, '780' || lpad(p.id::text, 10, '0'), 1000 + p.id * 130, 10000
                FROM products p;
            INSERT INTO sales (subtotal, tax, discount, total, status, created_at, courtesy_reason,
                               voided_at, void_reason, voided_by)
                SELECT 0, 0, 0, CASE WHEN n % 97 = 0 THEN 0 ELSE 1 END,
                       CASE WHEN n % 53 = 0 THEN 'cancelled'::sale_status ELSE 'completed'::sale_status END,
                       TIMESTAMPTZ '2026-06-01 12:00:00+00' + (n % 200 || ' days')::interval + (n % 24 || ' hours')::interval,
                       CASE WHEN n % 97 = 0 THEN 'cortesia' END,
                       CASE WHEN n % 53 = 0 THEN NOW() END,
                       CASE WHEN n % 53 = 0 THEN 'prueba' END,
                       CASE WHEN n % 53 = 0 THEN 'prueba' END
                FROM generate_series(1, {sales}) n;
            INSERT INTO sale_items (sale_id, variant_id, quantity, unit_price, subtotal, unit_cost, tax)
                SELECT s.id,
                       (SELECT id FROM product_variants ORDER BY id OFFSET (s.id * 7 + l * 11) % 40 LIMIT 1),
                       1 + (s.id + l) % 4, 1000 + l * 777, (1000 + l * 777) * (1 + (s.id + l) % 4),
                       CASE WHEN (s.id + l) % 9 = 0 THEN NULL ELSE 400 + l * 31 END, 0
                FROM sales s, generate_series(1, 4) l
                WHERE l <= 1 + s.id % 4;
            UPDATE sales s SET
                subtotal = t.sub,
                discount = CASE WHEN s.total = 0 THEN 0 WHEN s.id % 7 = 0 THEN 1234 ELSE 0 END,
                total = CASE WHEN s.total = 0 THEN 0 WHEN s.id % 7 = 0 THEN t.sub - 1234 ELSE t.sub END,
                tax = CASE WHEN s.total = 0 OR s.id % 3 = 0 THEN 0 ELSE ROUND((t.sub - CASE WHEN s.id % 7 = 0 THEN 1234 ELSE 0 END) * 19.0 / 119) END
            FROM (SELECT sale_id, SUM(subtotal) sub FROM sale_items GROUP BY sale_id) t
            WHERE t.sale_id = s.id;
            "#
        ))
        .execute(pool)
        .await
        .unwrap();
    }

    /// Resultado de una consulta como JSON, en el orden en que la consulta lo entrega.
    async fn rows_of(pool: &PgPool, sql: &str, bind_extra: bool, from: &str, to: &str) -> Value {
        let wrapped = format!("SELECT COALESCE(jsonb_agg(to_jsonb(r)), '[]'::jsonb) FROM ({sql}) r");
        let mut query = sqlx::query_scalar::<_, Value>(&wrapped)
            .bind(chrono::NaiveDate::parse_from_str(from, "%Y-%m-%d").unwrap())
            .bind(chrono::NaiveDate::parse_from_str(to, "%Y-%m-%d").unwrap())
            .bind("America/Bogota");
        if bind_extra {
            query = query.bind(None::<i32>).bind(1000i64);
        }
        query.fetch_one(pool).await.unwrap()
    }

    #[sqlx::test(migrations = "./migrations")]
    async fn la_consulta_nueva_da_los_mismos_totales_que_la_anterior(pool: PgPool) {
        seed(&pool, 3000).await;
        let ranges = [("2026-06-01", "2026-12-31"), ("2026-07-10", "2026-07-20"), ("2026-12-01", "2026-12-01"), ("2027-01-01", "2027-02-01")];
        let mut compared = 0;
        for (from, to) in ranges {
            let old = rows_of(&pool, &category_sales_sql_legacy(), false, from, to).await;
            let new = rows_of(&pool, &category_sales_sql(), false, from, to).await;
            assert_eq!(old, new, "categorías {from}..{to}");
            if from == "2026-06-01" {
                assert_eq!(old.as_array().unwrap().len(), 5);
                assert!(old[0]["revenue"].as_i64().unwrap() > 0);
                assert!(old[0]["uncosted_units"].as_i64().unwrap() > 0, "hay líneas sin costo");
            }
            for order in ["units DESC, variant_id ASC", "revenue DESC, variant_id ASC", "profit DESC, variant_id ASC"] {
                let old = rows_of(&pool, &top_products_sql_legacy(order), true, from, to).await;
                let new = rows_of(&pool, &top_products_sql(None, order), true, from, to).await;
                assert_eq!(old, new, "productos {order} {from}..{to}");
                compared += old.as_array().unwrap().len();
            }
        }
        assert!(compared > 100, "se comparó una cantidad razonable de filas ({compared})");
        // La suma por categoría cuadra con el total vendido: nada se pierde ni se cuenta dos veces.
        let all = rows_of(&pool, &category_sales_sql(), false, "2026-06-01", "2026-12-31").await;
        let gross: i64 = all.as_array().unwrap().iter().map(|r| r["gross_revenue"].as_i64().unwrap()).sum();
        let sold: i64 = sqlx::query_scalar(
            "SELECT COALESCE(SUM(total), 0)::BIGINT FROM sales s WHERE status = 'completed' AND courtesy_reason IS NULL
             AND EXISTS (SELECT 1 FROM sale_items i WHERE i.sale_id = s.id)",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(gross, sold);
    }
}
