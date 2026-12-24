-- PERF-04: resumen diario de ventas para los reportes de rango largo.
--
-- Reglas:
--  * El resumen NUNCA es la fuente de verdad: se reconstruye siempre desde `sales` / `sale_items`
--    con la MISMA fórmula que el cálculo directo (lo hace la aplicación; ver reports/summary.rs).
--  * Los triggers solo MARCAN días «sucios» (cualquier alta, cambio o baja en ventas o renglones:
--    importar, editar, anular, devolver, backfill de costos…). Antes de leer, la aplicación recalcula
--    los días sucios. Así ninguna ruta de código puede dejar el resumen desactualizado.
--  * Aditiva e idempotente: no toca datos existentes. Todos los días con ventas quedan marcados
--    como sucios al instalar (se recalculan la primera vez que se pide un reporte largo).
CREATE TABLE IF NOT EXISTS sales_summary_meta (
    id       INT PRIMARY KEY CHECK (id = 1),
    timezone TEXT NOT NULL,
    built_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE SEQUENCE IF NOT EXISTS sales_summary_stamp;

CREATE TABLE IF NOT EXISTS sales_daily_dirty (
    day   DATE PRIMARY KEY,
    stamp BIGINT NOT NULL
);

-- Totales «crudos» de un día local (los mismos que suman los reportes; todo en BIGINT).
CREATE TABLE IF NOT EXISTS sales_daily_summary (
    day                      DATE PRIMARY KEY,
    tickets                  BIGINT NOT NULL,
    gross_sales              BIGINT NOT NULL,
    discount_total           BIGINT NOT NULL,
    tax_total                BIGINT NOT NULL,
    cancelled_count          BIGINT NOT NULL,
    refunded_count           BIGINT NOT NULL,
    courtesy_count           BIGINT NOT NULL,
    courtesy_value           BIGINT NOT NULL,
    cogs                     BIGINT NOT NULL,
    units_sold_milli         BIGINT NOT NULL,
    items_without_cost       BIGINT NOT NULL,
    courtesy_cost            BIGINT NOT NULL,
    cogs_costed_non_courtesy BIGINT NOT NULL,
    uncosted_tickets         BIGINT NOT NULL,
    profit_base_net_sales    BIGINT NOT NULL
);

CREATE OR REPLACE FUNCTION sales_summary_tz() RETURNS TEXT AS $$
    SELECT timezone FROM app_settings WHERE id = 1
$$ LANGUAGE SQL STABLE;

-- Marca los días locales de las ventas tocadas.
CREATE OR REPLACE FUNCTION sales_summary_mark_sales() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        INSERT INTO sales_daily_dirty (day, stamp)
        SELECT d, nextval('sales_summary_stamp')
          FROM (SELECT DISTINCT (created_at AT TIME ZONE sales_summary_tz())::DATE AS d FROM new_rows) x
        ON CONFLICT (day) DO UPDATE SET stamp = EXCLUDED.stamp;
    ELSIF TG_OP = 'DELETE' THEN
        INSERT INTO sales_daily_dirty (day, stamp)
        SELECT d, nextval('sales_summary_stamp')
          FROM (SELECT DISTINCT (created_at AT TIME ZONE sales_summary_tz())::DATE AS d FROM old_rows) x
        ON CONFLICT (day) DO UPDATE SET stamp = EXCLUDED.stamp;
    ELSE
        INSERT INTO sales_daily_dirty (day, stamp)
        SELECT d, nextval('sales_summary_stamp')
          FROM (SELECT (created_at AT TIME ZONE sales_summary_tz())::DATE AS d FROM new_rows
                UNION
                SELECT (created_at AT TIME ZONE sales_summary_tz())::DATE FROM old_rows) x
        ON CONFLICT (day) DO UPDATE SET stamp = EXCLUDED.stamp;
    END IF;
    RETURN NULL;
END
$$ LANGUAGE plpgsql;

-- Marca los días locales de las ventas a las que pertenecen los renglones tocados.
CREATE OR REPLACE FUNCTION sales_summary_mark_items() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        INSERT INTO sales_daily_dirty (day, stamp)
        SELECT d, nextval('sales_summary_stamp')
          FROM (SELECT DISTINCT (s.created_at AT TIME ZONE sales_summary_tz())::DATE AS d
                  FROM new_rows r JOIN sales s ON s.id = r.sale_id) x
        ON CONFLICT (day) DO UPDATE SET stamp = EXCLUDED.stamp;
    ELSIF TG_OP = 'DELETE' THEN
        INSERT INTO sales_daily_dirty (day, stamp)
        SELECT d, nextval('sales_summary_stamp')
          FROM (SELECT DISTINCT (s.created_at AT TIME ZONE sales_summary_tz())::DATE AS d
                  FROM old_rows r JOIN sales s ON s.id = r.sale_id) x
        ON CONFLICT (day) DO UPDATE SET stamp = EXCLUDED.stamp;
    ELSE
        INSERT INTO sales_daily_dirty (day, stamp)
        SELECT d, nextval('sales_summary_stamp')
          FROM (SELECT (s.created_at AT TIME ZONE sales_summary_tz())::DATE AS d
                  FROM new_rows r JOIN sales s ON s.id = r.sale_id
                UNION
                SELECT (s.created_at AT TIME ZONE sales_summary_tz())::DATE
                  FROM old_rows r JOIN sales s ON s.id = r.sale_id) x
        ON CONFLICT (day) DO UPDATE SET stamp = EXCLUDED.stamp;
    END IF;
    RETURN NULL;
END
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS sales_summary_ins ON sales;
DROP TRIGGER IF EXISTS sales_summary_upd ON sales;
DROP TRIGGER IF EXISTS sales_summary_del ON sales;
CREATE TRIGGER sales_summary_ins AFTER INSERT ON sales
    REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION sales_summary_mark_sales();
CREATE TRIGGER sales_summary_upd AFTER UPDATE ON sales
    REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION sales_summary_mark_sales();
CREATE TRIGGER sales_summary_del AFTER DELETE ON sales
    REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION sales_summary_mark_sales();

DROP TRIGGER IF EXISTS sales_summary_ins ON sale_items;
DROP TRIGGER IF EXISTS sales_summary_upd ON sale_items;
DROP TRIGGER IF EXISTS sales_summary_del ON sale_items;
CREATE TRIGGER sales_summary_ins AFTER INSERT ON sale_items
    REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION sales_summary_mark_items();
CREATE TRIGGER sales_summary_upd AFTER UPDATE ON sale_items
    REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION sales_summary_mark_items();
CREATE TRIGGER sales_summary_del AFTER DELETE ON sale_items
    REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION sales_summary_mark_items();

-- Todo lo que ya existe queda pendiente de calcular (el resumen se llena la primera vez que se usa).
INSERT INTO sales_daily_dirty (day, stamp)
SELECT d, nextval('sales_summary_stamp')
  FROM (SELECT DISTINCT (created_at AT TIME ZONE sales_summary_tz())::DATE AS d FROM sales) x
ON CONFLICT (day) DO NOTHING;
