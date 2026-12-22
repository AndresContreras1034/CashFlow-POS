-- Consultas de los reportes con parámetros fijos (12 meses, America/Bogota).
-- ANTES (consultas de la versión 0.1.4). Mantener igual a src-tauri/src/modules/reports/repository.rs.
\timing on
\echo === POR CATEGORIA ===
WITH filtered_sales AS (
        SELECT s.*
        FROM sales s
        WHERE s.status = 'completed'
          AND s.created_at >= ((CURRENT_DATE - 365)::DATE::TIMESTAMP AT TIME ZONE 'America/Bogota')
          AND s.created_at < ((CURRENT_DATE::DATE + 1)::TIMESTAMP AT TIME ZONE 'America/Bogota')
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

           ,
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
,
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
           , total_sales AS (
               SELECT COALESCE(SUM(total), 0)::BIGINT AS amount
               FROM costed_sales
               WHERE courtesy_reason IS NULL
           )
           SELECT category_totals.*, total_sales.amount AS total_sales
           FROM category_totals
           CROSS JOIN total_sales
           ORDER BY revenue DESC, category_id ASC;
\echo === POR PRODUCTO ===
WITH filtered_sales AS (
        SELECT s.id, s.created_at, s.total, s.tax, s.courtesy_reason
        FROM sales s
        WHERE s.status = 'completed'
          AND s.created_at >= ((CURRENT_DATE - 365)::DATE::TIMESTAMP AT TIME ZONE 'America/Bogota')
          AND s.created_at < ((CURRENT_DATE::DATE + 1)::TIMESTAMP AT TIME ZONE 'America/Bogota')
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

           ,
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
,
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
           , total_sales AS (
               SELECT COALESCE(SUM(total), 0)::BIGINT AS amount
               FROM costed_sales
               WHERE courtesy_reason IS NULL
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
           WHERE (NULL::INT IS NULL OR p.category_id = NULL)
           ORDER BY revenue DESC, variant_id ASC
           LIMIT 10;
