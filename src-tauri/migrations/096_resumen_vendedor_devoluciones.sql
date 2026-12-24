-- PERF-04 (3.ª etapa): resumen diario por vendedor y de devoluciones, para los reportes de rendimiento
-- (quién rinde, mezcla pagado/fiado, devoluciones, descuentos y cortesías, comparativos).
--
-- Igual que 094/095: el resumen NUNCA es fuente de verdad. La aplicación lo recalcula día por día
-- desde las ventas (reports/summary.rs) cuando el día está marcado «sucio», y estos triggers solo
-- MARCAN días. Se marca el día cuando cambia cualquier cosa que lo afecte:
--   * pagos de una venta (cambia lo fiado y lo cobrado),
--   * la atribución de una venta a un vendedor (llega DESPUÉS de crear la venta) y la jornada
--     importada que la define,
--   * devoluciones y sus renglones (confirmar, anular), en el día de la devolución.
-- Aditiva e idempotente. Todos los días con ventas quedan pendientes de recalcular al instalar.

-- Una fila por día y vendedor. worker_id = '' es «sin vendedor» (venta hecha en el computador).
CREATE TABLE IF NOT EXISTS sales_daily_seller (
    day             DATE   NOT NULL,
    worker_id       TEXT   NOT NULL,
    tickets         BIGINT NOT NULL,
    sales_total     BIGINT NOT NULL,
    tax_total       BIGINT NOT NULL,
    discount_total  BIGINT NOT NULL,
    credit_total    BIGINT NOT NULL,
    paid_cash       BIGINT NOT NULL,
    paid_card       BIGINT NOT NULL,
    paid_transfer   BIGINT NOT NULL,
    courtesy_count  BIGINT NOT NULL,
    courtesy_value  BIGINT NOT NULL,
    PRIMARY KEY (day, worker_id)
);

-- Devoluciones confirmadas por DÍA DE LA DEVOLUCIÓN, vendedor de la venta original, producto y motivo.
CREATE TABLE IF NOT EXISTS sales_daily_returns (
    day         DATE   NOT NULL,
    worker_id   TEXT   NOT NULL,
    variant_id  INT    NOT NULL,
    reason_code VARCHAR(20) NOT NULL,
    destination VARCHAR(10) NOT NULL,
    units       BIGINT NOT NULL,
    value       BIGINT NOT NULL,
    tax         BIGINT NOT NULL,
    PRIMARY KEY (day, worker_id, variant_id, reason_code, destination)
);

-- Para marcar rápido y para las búsquedas por venta que hacen los triggers.
CREATE INDEX IF NOT EXISTS idx_imported_workday_sales_sale ON imported_workday_sales (sale_id);
CREATE INDEX IF NOT EXISTS idx_sale_returns_sale ON sale_returns (sale_id);
CREATE INDEX IF NOT EXISTS idx_sale_returns_created ON sale_returns (created_at);

CREATE OR REPLACE FUNCTION sales_summary_mark_days(days DATE[]) RETURNS void AS $$
    INSERT INTO sales_daily_dirty (day, stamp)
    SELECT d, nextval('sales_summary_stamp') FROM (SELECT DISTINCT unnest(days) AS d) x WHERE d IS NOT NULL
    ON CONFLICT (day) DO UPDATE SET stamp = EXCLUDED.stamp
$$ LANGUAGE SQL;

-- Días (de venta y de devolución) que dependen de estas ventas.
CREATE OR REPLACE FUNCTION sales_summary_days_of_sales(sale_ids INT[]) RETURNS DATE[] AS $$
    SELECT COALESCE(array_agg(DISTINCT d), '{}') FROM (
        SELECT (s.created_at AT TIME ZONE sales_summary_tz())::DATE AS d FROM sales s WHERE s.id = ANY (sale_ids)
        UNION
        SELECT (r.created_at AT TIME ZONE sales_summary_tz())::DATE FROM sale_returns r WHERE r.sale_id = ANY (sale_ids)
    ) x
$$ LANGUAGE SQL STABLE;

-- Pagos e importaciones: ambas tablas tienen `sale_id`.
CREATE OR REPLACE FUNCTION sales_summary_mark_by_sale() RETURNS trigger AS $$
DECLARE ids INT[];
BEGIN
    IF TG_OP = 'INSERT' THEN
        SELECT array_agg(DISTINCT sale_id) INTO ids FROM new_rows;
    ELSIF TG_OP = 'DELETE' THEN
        SELECT array_agg(DISTINCT sale_id) INTO ids FROM old_rows;
    ELSE
        SELECT array_agg(DISTINCT sale_id) INTO ids FROM (SELECT sale_id FROM new_rows UNION SELECT sale_id FROM old_rows) u;
    END IF;
    PERFORM sales_summary_mark_days(sales_summary_days_of_sales(COALESCE(ids, '{}')));
    RETURN NULL;
END
$$ LANGUAGE plpgsql;

-- Si cambia el vendedor de una jornada importada, cambian todas sus ventas.
CREATE OR REPLACE FUNCTION sales_summary_mark_import() RETURNS trigger AS $$
DECLARE ids INT[];
BEGIN
    IF TG_OP = 'DELETE' THEN
        SELECT array_agg(DISTINCT i.sale_id) INTO ids FROM imported_workday_sales i JOIN old_rows o ON o.device_id = i.device_id AND o.export_id = i.source_export_id;
    ELSE
        SELECT array_agg(DISTINCT i.sale_id) INTO ids FROM imported_workday_sales i JOIN new_rows o ON o.device_id = i.device_id AND o.export_id = i.source_export_id;
    END IF;
    PERFORM sales_summary_mark_days(sales_summary_days_of_sales(COALESCE(ids, '{}')));
    RETURN NULL;
END
$$ LANGUAGE plpgsql;

-- Devoluciones: el día de la devolución (y el de la venta, por si se mira desde allí).
CREATE OR REPLACE FUNCTION sales_summary_mark_returns() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        PERFORM sales_summary_mark_days(ARRAY(SELECT (created_at AT TIME ZONE sales_summary_tz())::DATE FROM new_rows));
    ELSIF TG_OP = 'DELETE' THEN
        PERFORM sales_summary_mark_days(ARRAY(SELECT (created_at AT TIME ZONE sales_summary_tz())::DATE FROM old_rows));
    ELSE
        PERFORM sales_summary_mark_days(ARRAY(
            SELECT (created_at AT TIME ZONE sales_summary_tz())::DATE FROM new_rows
            UNION SELECT (created_at AT TIME ZONE sales_summary_tz())::DATE FROM old_rows));
    END IF;
    RETURN NULL;
END
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION sales_summary_mark_return_items() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        PERFORM sales_summary_mark_days(ARRAY(SELECT (r.created_at AT TIME ZONE sales_summary_tz())::DATE FROM sale_returns r WHERE r.id IN (SELECT return_id FROM new_rows)));
    ELSIF TG_OP = 'DELETE' THEN
        PERFORM sales_summary_mark_days(ARRAY(SELECT (r.created_at AT TIME ZONE sales_summary_tz())::DATE FROM sale_returns r WHERE r.id IN (SELECT return_id FROM old_rows)));
    ELSE
        PERFORM sales_summary_mark_days(ARRAY(SELECT (r.created_at AT TIME ZONE sales_summary_tz())::DATE FROM sale_returns r
            WHERE r.id IN (SELECT return_id FROM new_rows UNION SELECT return_id FROM old_rows)));
    END IF;
    RETURN NULL;
END
$$ LANGUAGE plpgsql;

-- Si una venta cambia (anular, reembolsar…), cambian las devoluciones que se cuentan: se marca el día de
-- cada devolución suya (la venta ya marca el suyo con el trigger de 094).
CREATE OR REPLACE FUNCTION sales_summary_mark_sale_returns() RETURNS trigger AS $$
BEGIN
    PERFORM sales_summary_mark_days(ARRAY(
        SELECT (r.created_at AT TIME ZONE sales_summary_tz())::DATE
          FROM sale_returns r WHERE r.sale_id IN (SELECT id FROM new_rows)));
    RETURN NULL;
END
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS sales_summary_returns_upd ON sales;
CREATE TRIGGER sales_summary_returns_upd AFTER UPDATE ON sales
    REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION sales_summary_mark_sale_returns();

DROP TRIGGER IF EXISTS sales_summary_ins ON sale_payments;
DROP TRIGGER IF EXISTS sales_summary_upd ON sale_payments;
DROP TRIGGER IF EXISTS sales_summary_del ON sale_payments;
CREATE TRIGGER sales_summary_ins AFTER INSERT ON sale_payments
    REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION sales_summary_mark_by_sale();
CREATE TRIGGER sales_summary_upd AFTER UPDATE ON sale_payments
    REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION sales_summary_mark_by_sale();
CREATE TRIGGER sales_summary_del AFTER DELETE ON sale_payments
    REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION sales_summary_mark_by_sale();

DROP TRIGGER IF EXISTS sales_summary_ins ON imported_workday_sales;
DROP TRIGGER IF EXISTS sales_summary_upd ON imported_workday_sales;
DROP TRIGGER IF EXISTS sales_summary_del ON imported_workday_sales;
CREATE TRIGGER sales_summary_ins AFTER INSERT ON imported_workday_sales
    REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION sales_summary_mark_by_sale();
CREATE TRIGGER sales_summary_upd AFTER UPDATE ON imported_workday_sales
    REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION sales_summary_mark_by_sale();
CREATE TRIGGER sales_summary_del AFTER DELETE ON imported_workday_sales
    REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION sales_summary_mark_by_sale();

DROP TRIGGER IF EXISTS sales_summary_upd ON workday_sales_imports;
DROP TRIGGER IF EXISTS sales_summary_del ON workday_sales_imports;
CREATE TRIGGER sales_summary_upd AFTER UPDATE ON workday_sales_imports
    REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION sales_summary_mark_import();
CREATE TRIGGER sales_summary_del AFTER DELETE ON workday_sales_imports
    REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION sales_summary_mark_import();

DROP TRIGGER IF EXISTS sales_summary_ins ON sale_returns;
DROP TRIGGER IF EXISTS sales_summary_upd ON sale_returns;
DROP TRIGGER IF EXISTS sales_summary_del ON sale_returns;
CREATE TRIGGER sales_summary_ins AFTER INSERT ON sale_returns
    REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION sales_summary_mark_returns();
CREATE TRIGGER sales_summary_upd AFTER UPDATE ON sale_returns
    REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION sales_summary_mark_returns();
CREATE TRIGGER sales_summary_del AFTER DELETE ON sale_returns
    REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION sales_summary_mark_returns();

DROP TRIGGER IF EXISTS sales_summary_ins ON sale_return_items;
DROP TRIGGER IF EXISTS sales_summary_upd ON sale_return_items;
DROP TRIGGER IF EXISTS sales_summary_del ON sale_return_items;
CREATE TRIGGER sales_summary_ins AFTER INSERT ON sale_return_items
    REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION sales_summary_mark_return_items();
CREATE TRIGGER sales_summary_upd AFTER UPDATE ON sale_return_items
    REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION sales_summary_mark_return_items();
CREATE TRIGGER sales_summary_del AFTER DELETE ON sale_return_items
    REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION sales_summary_mark_return_items();

-- Todo lo ya resumido con 094/095 no tiene estas filas: todo queda pendiente de recalcular.
INSERT INTO sales_daily_dirty (day, stamp)
SELECT d, nextval('sales_summary_stamp')
  FROM (SELECT DISTINCT (created_at AT TIME ZONE sales_summary_tz())::DATE AS d FROM sales
        UNION SELECT DISTINCT (created_at AT TIME ZONE sales_summary_tz())::DATE FROM sale_returns) x
ON CONFLICT (day) DO UPDATE SET stamp = EXCLUDED.stamp;
