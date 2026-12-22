-- ============================================================
-- MIGRACIÓN 069: correcciones de la revisión de funciones con dinero
-- ============================================================
-- 1) Un código de barras o SKU de variante no puede coincidir con el código de
--    una presentación (caja, media caja...). El importador de jornadas da
--    prioridad a las variantes: si coincidieran, una caja vendida se
--    importaría como 1 unidad y el stock bajaría 12 veces menos, sin avisar.
--    La presentación ya valida lo contrario al guardarse; esto cierra el otro
--    sentido en TODAS las rutas (pantalla, importación masiva, etc.).
--    No toca datos existentes: solo mira lo que se escribe desde ahora.
-- 2) `sale_returns.deliverer_name` (100) era más corto que
--    `delivery_drivers.name` (120): con un entregador de nombre largo la
--    devolución fallaba al copiarlo. Ampliar un VARCHAR no reescribe la tabla.

CREATE OR REPLACE FUNCTION ck_variant_code_not_presentation() RETURNS trigger AS $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM product_presentations p
        WHERE p.barcode IS NOT NULL
          AND (p.barcode = NEW.barcode OR p.barcode = NEW.sku)
    ) THEN
        RAISE EXCEPTION 'Ese código ya pertenece a una presentación (caja, media caja...): usa otro código para la variante';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_variant_code_not_presentation ON product_variants;
CREATE TRIGGER trg_variant_code_not_presentation
    BEFORE INSERT OR UPDATE OF barcode, sku ON product_variants
    FOR EACH ROW EXECUTE FUNCTION ck_variant_code_not_presentation();

ALTER TABLE sale_returns ALTER COLUMN deliverer_name TYPE VARCHAR(120);
