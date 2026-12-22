-- Consultas de los reportes con parámetros fijos (12 meses, America/Bogota).
-- DESPUÉS (una sola pasada por las líneas). Mantener igual a src-tauri/src/modules/reports/repository.rs.
\timing on
\echo === POR CATEGORIA ===
WITH period_sales AS (
        SELECT s.id, s.total, s.tax
        FROM sales s
        WHERE s.status = 'completed'
          AND s.courtesy_reason IS NULL
          AND s.created_at >= ((CURRENT_DATE - 365)::DATE::TIMESTAMP AT TIME ZONE 'America/Bogota')
          AND s.created_at < ((CURRENT_DATE::DATE + 1)::TIMESTAMP AT TIME ZONE 'America/Bogota')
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
,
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
              , total_sales AS (
               SELECT COALESCE(SUM(total), 0)::BIGINT AS amount
               FROM sales WHERE status='completed' AND created_at >= (CURRENT_DATE - 365)::DATE::TIMESTAMP AT TIME ZONE 'America/Bogota' AND created_at < (CURRENT_DATE::DATE + 1)::TIMESTAMP AT TIME ZONE 'America/Bogota' AND courtesy_reason IS NULL
           )
           SELECT category_totals.*, total_sales.amount AS total_sales
           FROM category_totals
           CROSS JOIN total_sales
           ORDER BY revenue DESC, category_id ASC;
\echo === POR PRODUCTO ===
WITH period_sales AS (
        SELECT s.id, s.total, s.tax
        FROM sales s
        WHERE s.status = 'completed'
          AND s.courtesy_reason IS NULL
          AND s.created_at >= ((CURRENT_DATE - 365)::DATE::TIMESTAMP AT TIME ZONE 'America/Bogota')
          AND s.created_at < ((CURRENT_DATE::DATE + 1)::TIMESTAMP AT TIME ZONE 'America/Bogota')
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
               FROM sales WHERE status='completed' AND created_at >= (CURRENT_DATE - 365)::DATE::TIMESTAMP AT TIME ZONE 'America/Bogota' AND created_at < (CURRENT_DATE::DATE + 1)::TIMESTAMP AT TIME ZONE 'America/Bogota' AND courtesy_reason IS NULL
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
