-- ============================================================
-- MIGRACIÓN 048: ventas de ruta sin existencias y ventas descartadas
-- ============================================================

-- Las ventas de una jornada ya ocurrieron: su importación puede dejar
-- existencias negativas aunque la variante no lo permita. Para el resto de
-- salidas la regla sigue igual. Un CHECK no puede distinguirlo (y además
-- impediría editar la variante que quedó en negativo), así que pasa a trigger.
ALTER TABLE product_variants DROP CONSTRAINT product_variants_stock_policy;

CREATE FUNCTION enforce_variant_stock_policy() RETURNS TRIGGER AS $$
BEGIN
    IF NEW.stock < 0 AND NOT NEW.allow_negative
       AND current_setting('cashflow.route_import', TRUE) IS DISTINCT FROM 'on'
       AND (TG_OP = 'INSERT' OR NEW.stock < OLD.stock OR OLD.allow_negative)
    THEN
        RAISE EXCEPTION 'La variante % no permite existencias negativas', NEW.id
            USING ERRCODE = 'check_violation', CONSTRAINT = 'product_variants_stock_policy';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_product_variants_stock_policy
    BEFORE INSERT OR UPDATE OF stock, allow_negative ON product_variants
    FOR EACH ROW EXECUTE FUNCTION enforce_variant_stock_policy();

-- Ventas pendientes que alguien decidió no importar. No se borra nada: la
-- jornada recibida y su contenido siguen guardados.
CREATE TABLE workday_sale_dismissals (
    device_id      TEXT NOT NULL,
    source_sale_id TEXT NOT NULL,
    export_id      TEXT NOT NULL,
    reason         TEXT NOT NULL,
    dismissed_by   TEXT NOT NULL,
    dismissed_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (device_id, source_sale_id),
    FOREIGN KEY (device_id, export_id)
        REFERENCES workday_sales_imports (device_id, export_id) ON DELETE RESTRICT,
    CONSTRAINT ck_workday_sale_dismissals_reason
        CHECK (char_length(btrim(reason)) BETWEEN 1 AND 200)
);
