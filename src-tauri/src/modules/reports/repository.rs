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
                SUM(ROUND(si.unit_cost::NUMERIC * si.quantity_milli / 1000))
                    FILTER (WHERE si.unit_cost IS NOT NULL),
                0
            )::BIGINT AS known_cogs,
            COALESCE(SUM(si.quantity_milli), 0)::BIGINT / 1000 AS units_sold,
            COALESCE(SUM(si.quantity_milli), 0)::BIGINT AS units_sold_milli,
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
            COALESCE(items.units_sold_milli, 0)::BIGINT AS units_sold_milli,
            COALESCE(items.items_without_cost, 0)::BIGINT AS items_without_cost,
            COALESCE(items.item_count, 0)::BIGINT AS item_count
        FROM filtered_sales s
        LEFT JOIN item_totals_by_sale items ON items.sale_id = s.id
    )
"#;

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
            si.quantity_milli AS quantity_milli,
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
            si.quantity_milli AS quantity_milli,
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
            quantity_milli,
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
pub(super) struct SalesTotals {
    pub(super) tickets: i64,
    pub(super) gross_sales: i64,
    pub(super) discount_total: i64,
    pub(super) tax_total: i64,
    pub(super) cancelled_count: i64,
    pub(super) refunded_count: i64,
    pub(super) courtesy_count: i64,
    pub(super) courtesy_value: i64,
}

#[derive(sqlx::FromRow)]
pub(super) struct ItemTotals {
    pub(super) cogs: i64,
    pub(super) units_sold: i64,
    pub(super) units_sold_milli: i64,
    pub(super) items_without_cost: i64,
    pub(super) courtesy_cost: i64,
    pub(super) cogs_costed_non_courtesy: i64,
    pub(super) uncosted_tickets: i64,
    pub(super) profit_base_net_sales: i64,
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
    /// `true` = `sale_payments.method_source = 'default'` («Pagado» sin método declarado).
    unspecified: bool,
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
pub(super) struct ProductRankingRow {
    pub(super) product_id: i32,
    pub(super) variant_id: i32,
    pub(super) product_name: String,
    pub(super) attributes: serde_json::Value,
    pub(super) units: i64,
    pub(super) units_milli: i64,
    pub(super) gross_revenue: i64,
    pub(super) revenue: i64,
    pub(super) profit: i64,
    pub(super) costed_revenue: i64,
    pub(super) uncosted_units: i64,
    pub(super) total_sales: i64,
}

#[derive(sqlx::FromRow)]
pub(super) struct CategoryRankingRow {
    pub(super) category_id: i32,
    pub(super) category_name: String,
    pub(super) units: i64,
    pub(super) gross_revenue: i64,
    pub(super) revenue: i64,
    pub(super) profit: i64,
    pub(super) costed_revenue: i64,
    pub(super) uncosted_units: i64,
    pub(super) total_sales: i64,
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

/// Totales «crudos» de un rango: lo que suman los KPIs antes de derivar márgenes y promedios.
pub(super) struct RawTotals {
    pub(super) sales: SalesTotals,
    pub(super) items: ItemTotals,
}

pub async fn fetch_sales_kpis(
    pool: &PgPool,
    range: &DateRange,
    timezone: &str,
    currency_decimals: u8,
) -> Result<SalesKpis, sqlx::Error> {
    if super::summary::should_use_summary(range) {
        let raw = super::summary::raw_totals(pool, range, timezone).await?;
        return Ok(assemble_kpis(raw, currency_decimals));
    }
    fetch_sales_kpis_direct(pool, range, timezone, currency_decimals).await
}

/// Cálculo directo sobre `sales`/`sale_items` (la fuente de verdad).
pub async fn fetch_sales_kpis_direct(
    pool: &PgPool,
    range: &DateRange,
    timezone: &str,
    currency_decimals: u8,
) -> Result<SalesKpis, sqlx::Error> {
    let mut conn = pool.acquire().await?;
    let raw = fetch_raw_totals(&mut conn, range, timezone).await?;
    Ok(assemble_kpis(raw, currency_decimals))
}

pub(super) async fn fetch_raw_totals(
    pool: &mut sqlx::PgConnection,
    range: &DateRange,
    timezone: &str,
) -> Result<RawTotals, sqlx::Error> {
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
    .fetch_one(&mut *pool)
    .await?;

    let items_query = format!(
        r#"{COSTED_SALES_CTES}
           SELECT
               COALESCE(SUM(s.known_cogs), 0)::BIGINT AS "cogs",
               COALESCE(SUM(s.units_sold_milli), 0)::BIGINT / 1000 AS "units_sold",
               COALESCE(SUM(s.units_sold_milli), 0)::BIGINT AS "units_sold_milli",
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
        .fetch_one(&mut *pool)
        .await?;

    Ok(RawTotals { sales, items })
}

pub(super) fn assemble_kpis(raw: RawTotals, currency_decimals: u8) -> SalesKpis {
    let RawTotals { sales, items } = raw;
    let net_sales = sales.gross_sales - sales.tax_total;
    let gross_profit =
        items.profit_base_net_sales - items.cogs_costed_non_courtesy - items.courtesy_cost;
    let avg_ticket =
        divide_to_currency(sales.gross_sales, sales.tickets, currency_decimals).unwrap_or_default();

    SalesKpis {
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
        units_sold_milli: items.units_sold_milli,
        items_without_cost: items.items_without_cost,
        cancelled_count: sales.cancelled_count,
        refunded_count: sales.refunded_count,
        courtesy_count: sales.courtesy_count,
        courtesy_cost: items.courtesy_cost,
        uncosted_tickets: items.uncosted_tickets,
        profit_base_net_sales: items.profit_base_net_sales,
        courtesy_value: sales.courtesy_value,
    }
}

pub async fn fetch_sales_series(
    pool: &PgPool,
    range: &DateRange,
    timezone: &str,
    granularity: &str,
) -> Result<Vec<TimeSeriesPoint>, sqlx::Error> {
    if super::summary::should_use_summary(range) {
        return super::summary::series(pool, range, timezone, granularity).await;
    }
    fetch_sales_series_direct(pool, range, timezone, granularity).await
}

/// Cálculo directo sobre `sales`/`sale_items` (la fuente de verdad).
pub async fn fetch_sales_series_direct(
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
    // Se agrupa por (método, origen del método): lo cobrado sin método declarado (`default`)
    // es una categoría propia y no se mezcla con el efectivo que el vendedor eligió.
    // Consulta en tiempo de ejecución (no `query_as!`) para no regenerar la caché offline.
    let rows = sqlx::query_as::<_, PaymentMethodRow>(
        r#"SELECT
               sp.method AS method,
               (sp.method_source = 'default') AS unspecified,
               COUNT(DISTINCT sp.sale_id)::BIGINT AS tickets,
               COALESCE(SUM(sp.amount), 0)::BIGINT AS amount,
               SUM(SUM(sp.amount)) OVER ()::BIGINT AS total_amount
           FROM sale_payments sp
           JOIN sales s ON s.id = sp.sale_id
           WHERE s.status = 'completed'
             AND s.courtesy_reason IS NULL
             AND s.created_at >= ($1::DATE::TIMESTAMP AT TIME ZONE $3)
             AND s.created_at < (($2::DATE + 1)::TIMESTAMP AT TIME ZONE $3)
           GROUP BY sp.method, (sp.method_source = 'default')"#,
    )
    .bind(range.from)
    .bind(range.to)
    .bind(timezone)
    .fetch_all(pool)
    .await?;

    // Ticket counts are non-additive: a mixed-payment sale is counted for each method it uses.
    let total_amount = rows.first().map_or(0, |row| row.total_amount);
    let stat = |method: PaymentMethod, unspecified: bool| {
        let row = rows
            .iter()
            .find(|row| row.method == method && row.unspecified == unspecified);
        let amount = row.map_or(0, |row| row.amount);
        PaymentMethodStat {
            method,
            unspecified,
            tickets: row.map_or(0, |row| row.tickets),
            amount,
            share_bps: super::range::share_bps(amount, total_amount),
        }
    };
    let mut stats: Vec<PaymentMethodStat> = [
        PaymentMethod::Cash,
        PaymentMethod::Card,
        PaymentMethod::Transfer,
    ]
    .into_iter()
    .map(|method| stat(method, false))
    .collect();
    // «Pagado (sin método)» solo aparece si hubo cobros así: los informes viejos quedan idénticos.
    let unspecified = stat(PaymentMethod::Cash, true);
    if unspecified.amount > 0 {
        stats.push(unspecified);
    }
    Ok(stats)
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

pub async fn fetch_top_products(
    pool: &PgPool,
    range: &DateRange,
    timezone: &str,
    category_id: Option<i32>,
    limit: i64,
    rank_by: RankBy,
) -> Result<Vec<TopProduct>, sqlx::Error> {
    if super::summary::should_use_summary(range) {
        let rows = super::summary::product_rows(pool, range, timezone, category_id, limit, rank_by).await?;
        return Ok(rows.into_iter().map(top_product_from_row).collect());
    }
    fetch_top_products_direct(pool, range, timezone, category_id, limit, rank_by).await
}

pub(super) fn top_product_from_row(row: ProductRankingRow) -> TopProduct {
    TopProduct {
        product_id: row.product_id,
        variant_id: row.variant_id,
        product_name: row.product_name,
        attributes: row.attributes,
        units: row.units,
        units_milli: row.units_milli,
        gross_revenue: row.gross_revenue,
        revenue: row.revenue,
        profit: row.profit,
        margin_bps: (row.costed_revenue != 0)
            .then(|| super::range::margin_bps(row.profit, row.costed_revenue)),
        uncosted_units: row.uncosted_units,
        share_bps: super::range::share_bps(row.gross_revenue, row.total_sales),
    }
}

pub(super) fn category_from_row(row: CategoryRankingRow) -> CategorySales {
    CategorySales {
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
    }
}

/// Cálculo directo sobre `sales`/`sale_items` (la fuente de verdad).
pub async fn fetch_top_products_direct(
    pool: &PgPool,
    range: &DateRange,
    timezone: &str,
    category_id: Option<i32>,
    limit: i64,
    rank_by: RankBy,
) -> Result<Vec<TopProduct>, sqlx::Error> {
    let (costed_sales_ctes, total_sales_source) = if category_id.is_some() {
        (CATEGORY_COSTED_SALES_CTES, "period_sales")
    } else {
        (TOP_PRODUCTS_COSTED_SALES_CTES, "costed_sales")
    };
    let order_by = match rank_by {
        RankBy::Units => "units DESC, variant_id ASC",
        RankBy::Revenue => "revenue DESC, variant_id ASC",
        RankBy::Profit => "profit DESC, variant_id ASC",
    };
    let query = format!(
        r#"{costed_sales_ctes}
           {ALLOCATED_ITEMS_CTES},
           product_totals AS (
               SELECT
                   a.variant_id,
                   COALESCE(SUM(a.quantity_milli), 0)::BIGINT / 1000 AS units,
                   COALESCE(SUM(a.quantity_milli), 0)::BIGINT AS units_milli,
                   COALESCE(SUM(a.gross_alloc), 0)::BIGINT AS gross_revenue,
                   COALESCE(SUM(a.gross_alloc - a.tax_alloc), 0)::BIGINT AS revenue,
                   COALESCE(SUM(
                       CASE WHEN a.fully_costed
                           THEN a.gross_alloc - a.tax_alloc
                                - COALESCE(a.unit_cost::NUMERIC * a.quantity_milli / 1000, 0)
                           ELSE 0
                       END
                   ), 0)::BIGINT AS profit,
                   COALESCE(SUM(a.gross_alloc - a.tax_alloc)
                       FILTER (WHERE a.fully_costed), 0)::BIGINT AS costed_revenue,
                   COALESCE(SUM(a.quantity_milli)
                       FILTER (WHERE NOT a.fully_costed), 0)::BIGINT / 1000 AS uncosted_units
               FROM allocated_items a
               GROUP BY a.variant_id
           )
           , total_sales AS (
               SELECT COALESCE(SUM(total), 0)::BIGINT AS amount
               FROM {total_sales_source}
               WHERE courtesy_reason IS NULL
           )
           SELECT
               p.id AS product_id,
               v.id AS variant_id,
               p.name AS product_name,
               v.attributes,
               product_totals.units,
               product_totals.units_milli,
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
    );
    let rows = sqlx::query_as::<_, ProductRankingRow>(&query)
        .bind(range.from)
        .bind(range.to)
        .bind(timezone)
        .bind(category_id)
        .bind(limit)
        .fetch_all(pool)
        .await?;

    Ok(rows.into_iter().map(top_product_from_row).collect())
}

pub async fn fetch_sales_by_category(
    pool: &PgPool,
    range: &DateRange,
    timezone: &str,
) -> Result<Vec<CategorySales>, sqlx::Error> {
    if super::summary::should_use_summary(range) {
        let rows = super::summary::category_rows(pool, range, timezone).await?;
        return Ok(rows.into_iter().map(category_from_row).collect());
    }
    fetch_sales_by_category_direct(pool, range, timezone).await
}

/// Cálculo directo sobre `sales`/`sale_items` (la fuente de verdad).
pub async fn fetch_sales_by_category_direct(
    pool: &PgPool,
    range: &DateRange,
    timezone: &str,
) -> Result<Vec<CategorySales>, sqlx::Error> {
    let query = format!(
        r#"{COSTED_SALES_CTES}
           {ALLOCATED_ITEMS_CTES},
           category_totals AS (
               SELECT
                   c.id AS category_id,
                   c.name AS category_name,
                   COALESCE(SUM(a.quantity_milli), 0)::BIGINT / 1000 AS units,
                   COALESCE(SUM(a.quantity_milli), 0)::BIGINT AS units_milli,
                   COALESCE(SUM(a.gross_alloc), 0)::BIGINT AS gross_revenue,
                   COALESCE(SUM(a.gross_alloc - a.tax_alloc), 0)::BIGINT AS revenue,
                   COALESCE(SUM(
                       CASE WHEN a.fully_costed
                           THEN a.gross_alloc - a.tax_alloc
                                - COALESCE(a.unit_cost::NUMERIC * a.quantity_milli / 1000, 0)
                           ELSE 0
                       END
                   ), 0)::BIGINT AS profit,
                   COALESCE(SUM(a.gross_alloc - a.tax_alloc)
                       FILTER (WHERE a.fully_costed), 0)::BIGINT AS costed_revenue,
                   COALESCE(SUM(a.quantity_milli)
                       FILTER (WHERE NOT a.fully_costed), 0)::BIGINT / 1000 AS uncosted_units
               FROM allocated_items a
               JOIN product_variants v ON v.id = a.variant_id
               JOIN products p ON p.id = v.product_id
               JOIN categories c ON c.id = p.category_id
               GROUP BY c.id, c.name
           )
           , total_sales AS (
               SELECT COALESCE(SUM(total), 0)::BIGINT AS amount
               FROM costed_sales
               WHERE courtesy_reason IS NULL
           )
           SELECT category_totals.*, total_sales.amount AS total_sales
           FROM category_totals
           CROSS JOIN total_sales
           ORDER BY revenue DESC, category_id ASC"#
    );
    let rows = sqlx::query_as::<_, CategoryRankingRow>(&query)
        .bind(range.from)
        .bind(range.to)
        .bind(timezone)
        .fetch_all(pool)
        .await?;

    Ok(rows.into_iter().map(category_from_row).collect())
}

/// Totales por variante de UN rango (se usa por día para llenar `sales_daily_variant`).
/// `profit` va SIN redondear (NUMERIC): el redondeo se hace una sola vez, sobre la suma total.
#[derive(sqlx::FromRow)]
pub(super) struct VariantDayRow {
    pub(super) variant_id: i32,
    pub(super) units_milli: i64,
    pub(super) gross_revenue: i64,
    pub(super) revenue: i64,
    pub(super) profit: String,
    pub(super) costed_revenue: i64,
    pub(super) uncosted_milli: i64,
}

pub(super) async fn fetch_variant_totals(
    conn: &mut sqlx::PgConnection,
    range: &DateRange,
    timezone: &str,
) -> Result<Vec<VariantDayRow>, sqlx::Error> {
    let query = format!(
        r#"{COSTED_SALES_CTES}
           {ALLOCATED_ITEMS_CTES}
           SELECT
               a.variant_id,
               COALESCE(SUM(a.quantity_milli), 0)::BIGINT AS units_milli,
               COALESCE(SUM(a.gross_alloc), 0)::BIGINT AS gross_revenue,
               COALESCE(SUM(a.gross_alloc - a.tax_alloc), 0)::BIGINT AS revenue,
               COALESCE(SUM(
                   CASE WHEN a.fully_costed
                       THEN a.gross_alloc - a.tax_alloc
                            - COALESCE(a.unit_cost::NUMERIC * a.quantity_milli / 1000, 0)
                       ELSE 0
                   END
               ), 0)::TEXT AS profit,
               COALESCE(SUM(a.gross_alloc - a.tax_alloc)
                   FILTER (WHERE a.fully_costed), 0)::BIGINT AS costed_revenue,
               COALESCE(SUM(a.quantity_milli)
                   FILTER (WHERE NOT a.fully_costed), 0)::BIGINT AS uncosted_milli
           FROM allocated_items a
           GROUP BY a.variant_id"#
    );
    sqlx::query_as::<_, VariantDayRow>(&query)
        .bind(range.from)
        .bind(range.to)
        .bind(timezone)
        .fetch_all(&mut *conn)
        .await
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
                   (v.stock_milli::NUMERIC * v.cost::NUMERIC / 1000)::BIGINT AS stock_value_at_cost,
                   (v.cost = 0) AS cost_missing
               FROM product_variants v
               JOIN products p ON p.id = v.product_id
               WHERE v.is_active
                 AND p.is_active
                 AND v.stock_milli > 0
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
                   COALESCE(SUM(stock_value_at_cost)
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
               COALESCE(SUM(stock_milli::NUMERIC * cost::NUMERIC / 1000)
                   FILTER (WHERE stock_milli > 0 AND cost > 0), 0)::BIGINT AS value_at_cost,
               COALESCE(SUM(stock_milli::NUMERIC * price::NUMERIC / 1000)
                   FILTER (WHERE stock_milli > 0 AND cost > 0), 0)::BIGINT AS potential_sale_value,
               COUNT(*) FILTER (WHERE cost > 0)::BIGINT AS variants_valued,
               COUNT(*) FILTER (WHERE stock_milli > 0 AND cost = 0)::BIGINT AS variants_without_cost,
               COUNT(*) FILTER (WHERE stock_milli < 0)::BIGINT AS negative_stock_variants,
               COALESCE(SUM(stock_milli) FILTER (WHERE stock_milli > 0), 0)::BIGINT / 1000 AS units_in_stock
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
               COALESCE(SUM(v.stock_milli), 0)::BIGINT / 1000 AS units,
               COALESCE(SUM(v.stock_milli::NUMERIC * v.cost::NUMERIC / 1000)
                   FILTER (WHERE v.cost > 0), 0)::BIGINT AS value_at_cost,
               COALESCE(SUM(v.stock_milli::NUMERIC * v.price::NUMERIC / 1000)
                   FILTER (WHERE v.cost > 0), 0)::BIGINT AS potential_sale_value,
               COUNT(*) FILTER (WHERE v.cost = 0)::BIGINT AS variants_without_cost
           FROM active_inventory_variants v
           JOIN categories c ON c.id = v.category_id
           WHERE v.stock_milli > 0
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
               SUM(stock_milli::NUMERIC * cost::NUMERIC / 1000)
                   FILTER (WHERE stock_milli > 0 AND cost > 0), 0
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
            COALESCE(SUM(si.unit_cost::NUMERIC * si.quantity_milli::NUMERIC / 1000)
                FILTER (WHERE si.unit_cost IS NOT NULL), 0)::BIGINT AS cogs,
            COUNT(*) FILTER (WHERE si.unit_cost IS NULL)::BIGINT AS uncosted_items,
            COALESCE(SUM(si.quantity_milli), 0)::BIGINT / 1000 AS units_sold,
            COALESCE(SUM(si.quantity_milli)
                FILTER (WHERE si.unit_cost IS NULL), 0)::BIGINT / 1000 AS units_uncosted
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
                   SUM(si.quantity_milli)::BIGINT / 1000 AS units_sold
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
