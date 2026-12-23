-- ============================================================
-- MIGRACIÓN 082: venta fraccionada — casilla «Caja» y cantidades en milésimas (F-3)
-- ============================================================
-- Diseño: DISENO-VENTA-FRACCIONADA §2, §4.1. Aditiva y re-ejecutable.
--
--  * `product_variants.fractional`: casilla «Caja» (la variante admite fracciones).
--  * Columna VERDAD `*_milli` (BIGINT, 1 unidad = 1000) junto a cada columna entera
--    heredada. Un trigger mantiene las dos en sincronía:
--      - si el escritor cambia la columna `*_milli`, la entera se DERIVA (piso para
--        existencias, techo para cantidades de línea/movimiento);
--      - si el escritor viejo solo cambia la entera, `*_milli` = entera × 1000 …
--        salvo en una variante «Caja», donde se rechaza (el escritor viejo no puede
--        manejar fracciones: debe fallar fuerte, no equivocarse en silencio).
--  * Nada cambia mientras nadie marque «Caja»: todo es entero × 1000.
--  * Los datos existentes se rellenan sin pérdida (entero × 1000) y no se toca
--    ninguna columna existente (ni `updated_at`).
--
-- Tablas: product_variants, inventory_movements, sale_items, sale_return_items,
-- seller_return_report_items, stocktake_lines. (`stock_min` sigue entero en unidades;
-- las compras al proveedor siguen enteras en la v1.)

-- ------------------------------------------------------------
-- 0. Funciones auxiliares (puras)
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION qty_milli_floor(m BIGINT) RETURNS INT
LANGUAGE sql IMMUTABLE AS $$ SELECT FLOOR(m::NUMERIC / 1000)::INT $$;

CREATE OR REPLACE FUNCTION qty_milli_ceil(m BIGINT) RETURNS INT
LANGUAGE sql IMMUTABLE AS $$ SELECT CEIL(m::NUMERIC / 1000)::INT $$;

-- ------------------------------------------------------------
-- 1. Columnas nuevas (nullable hasta rellenarlas)
-- ------------------------------------------------------------
ALTER TABLE product_variants
    ADD COLUMN IF NOT EXISTS fractional  BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS stock_milli BIGINT;

ALTER TABLE inventory_movements
    ADD COLUMN IF NOT EXISTS quantity_milli     BIGINT,
    ADD COLUMN IF NOT EXISTS stock_before_milli BIGINT,
    ADD COLUMN IF NOT EXISTS stock_after_milli  BIGINT;

ALTER TABLE sale_items
    ADD COLUMN IF NOT EXISTS quantity_milli BIGINT;

ALTER TABLE sale_return_items
    ADD COLUMN IF NOT EXISTS quantity_milli BIGINT;

ALTER TABLE seller_return_report_items
    ADD COLUMN IF NOT EXISTS quantity_milli     BIGINT,
    ADD COLUMN IF NOT EXISTS accepted_qty_milli BIGINT,
    ADD COLUMN IF NOT EXISTS sold_qty_milli     BIGINT;

ALTER TABLE stocktake_lines
    ADD COLUMN IF NOT EXISTS expected_stock_milli BIGINT,
    ADD COLUMN IF NOT EXISTS counted_stock_milli  BIGINT,
    ADD COLUMN IF NOT EXISTS stock_at_count_milli BIGINT;

-- ------------------------------------------------------------
-- 2. Relleno sin pérdida (entero × 1000). Antes de crear los triggers.
--    Las tablas grandes van por lotes de ids.
-- ------------------------------------------------------------
-- El relleno de variantes no debe mover `updated_at` (dato existente).
ALTER TABLE product_variants DISABLE TRIGGER trg_variants_updated_at;
UPDATE product_variants
   SET stock_milli = stock::BIGINT * 1000
 WHERE stock_milli IS NULL;
ALTER TABLE product_variants ENABLE TRIGGER trg_variants_updated_at;

DO $$
DECLARE
    lo BIGINT := 0;
    mx BIGINT;
BEGIN
    SELECT COALESCE(MAX(id), 0) INTO mx FROM inventory_movements;
    WHILE lo < mx LOOP
        UPDATE inventory_movements
           SET quantity_milli     = quantity::BIGINT * 1000,
               stock_before_milli = stock_before::BIGINT * 1000,
               stock_after_milli  = stock_after::BIGINT * 1000
         WHERE id > lo AND id <= lo + 20000
           AND (quantity_milli IS NULL OR stock_before_milli IS NULL OR stock_after_milli IS NULL);
        lo := lo + 20000;
    END LOOP;

    SELECT COALESCE(MAX(id), 0) INTO mx FROM sale_items;
    lo := 0;
    WHILE lo < mx LOOP
        UPDATE sale_items
           SET quantity_milli = quantity::BIGINT * 1000
         WHERE id > lo AND id <= lo + 20000
           AND quantity_milli IS NULL;
        lo := lo + 20000;
    END LOOP;
END
$$;

UPDATE sale_return_items
   SET quantity_milli = quantity::BIGINT * 1000
 WHERE quantity_milli IS NULL;

UPDATE seller_return_report_items
   SET quantity_milli     = quantity::BIGINT * 1000,
       accepted_qty_milli = accepted_qty::BIGINT * 1000,
       sold_qty_milli     = sold_qty::BIGINT * 1000
 WHERE quantity_milli IS NULL
    OR (accepted_qty IS NOT NULL AND accepted_qty_milli IS NULL)
    OR (sold_qty IS NOT NULL AND sold_qty_milli IS NULL);

UPDATE stocktake_lines
   SET expected_stock_milli = expected_stock::BIGINT * 1000,
       counted_stock_milli  = counted_stock::BIGINT * 1000,
       stock_at_count_milli = stock_at_count::BIGINT * 1000
 WHERE expected_stock_milli IS NULL
    OR stock_at_count_milli IS NULL
    OR (counted_stock IS NOT NULL AND counted_stock_milli IS NULL);

-- ------------------------------------------------------------
-- 3. Triggers de doble columna
-- ------------------------------------------------------------

-- 3.1 Variantes: `stock_milli` es la verdad; `stock` = piso(stock_milli / 1000).
CREATE OR REPLACE FUNCTION sync_variant_stock_milli() RETURNS TRIGGER AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.stock_milli IS NULL THEN
            IF NEW.fractional AND NEW.stock <> 0 THEN
                RAISE EXCEPTION 'La variante es «Caja»: escribe stock_milli, no stock'
                    USING ERRCODE = 'check_violation';
            END IF;
            NEW.stock_milli := NEW.stock::BIGINT * 1000;
        ELSE
            NEW.stock := qty_milli_floor(NEW.stock_milli);
        END IF;
    ELSE
        IF NEW.stock_milli IS DISTINCT FROM OLD.stock_milli THEN
            NEW.stock := qty_milli_floor(NEW.stock_milli);
        ELSIF NEW.stock IS DISTINCT FROM OLD.stock THEN
            IF NEW.fractional THEN
                RAISE EXCEPTION 'La variante % es «Caja»: escribe stock_milli, no stock', NEW.id
                    USING ERRCODE = 'check_violation';
            END IF;
            NEW.stock_milli := NEW.stock::BIGINT * 1000;
        END IF;

        -- Apagar «Caja» solo si nunca hubo fracciones (existencias, movimientos o ventas).
        IF OLD.fractional AND NOT NEW.fractional THEN
            IF NEW.stock_milli % 1000 <> 0
               OR EXISTS (SELECT 1 FROM inventory_movements m
                           WHERE m.variant_id = NEW.id
                             AND (m.quantity_milli % 1000 <> 0
                                  OR m.stock_before_milli % 1000 <> 0
                                  OR m.stock_after_milli % 1000 <> 0))
               OR EXISTS (SELECT 1 FROM sale_items si
                           WHERE si.variant_id = NEW.id
                             AND si.quantity_milli % 1000 <> 0)
            THEN
                RAISE EXCEPTION 'Esta variante ya se vendió o tiene stock en fracciones; no se puede volver a unidades enteras.'
                    USING ERRCODE = 'check_violation';
            END IF;
        END IF;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Antes que `trg_product_variants_stock_policy` (los triggers se ejecutan por orden alfabético).
DROP TRIGGER IF EXISTS trg_product_variants_milli_sync ON product_variants;
CREATE TRIGGER trg_product_variants_milli_sync
    BEFORE INSERT OR UPDATE ON product_variants
    FOR EACH ROW EXECUTE FUNCTION sync_variant_stock_milli();

-- La política de existencias negativas (048) ahora mira `stock_milli` y también se
-- dispara cuando solo cambia `stock_milli`. Misma regla, mismo mensaje.
CREATE OR REPLACE FUNCTION enforce_variant_stock_policy() RETURNS TRIGGER AS $$
BEGIN
    IF NEW.stock_milli < 0 AND NOT NEW.allow_negative
       AND current_setting('cashflow.route_import', TRUE) IS DISTINCT FROM 'on'
       AND (TG_OP = 'INSERT' OR NEW.stock_milli < OLD.stock_milli OR OLD.allow_negative)
    THEN
        RAISE EXCEPTION 'La variante % no permite existencias negativas', NEW.id
            USING ERRCODE = 'check_violation', CONSTRAINT = 'product_variants_stock_policy';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_product_variants_stock_policy ON product_variants;
CREATE TRIGGER trg_product_variants_stock_policy
    BEFORE INSERT OR UPDATE OF stock, stock_milli, allow_negative ON product_variants
    FOR EACH ROW EXECUTE FUNCTION enforce_variant_stock_policy();

-- 3.2 Movimientos: cantidad = techo, existencias antes/después = piso.
CREATE OR REPLACE FUNCTION sync_movement_milli() RETURNS TRIGGER AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.quantity_milli IS NULL THEN
            NEW.quantity_milli := NEW.quantity::BIGINT * 1000;
        ELSE
            NEW.quantity := qty_milli_ceil(NEW.quantity_milli);
        END IF;
        IF NEW.stock_before_milli IS NULL THEN
            NEW.stock_before_milli := NEW.stock_before::BIGINT * 1000;
        ELSE
            NEW.stock_before := qty_milli_floor(NEW.stock_before_milli);
        END IF;
        IF NEW.stock_after_milli IS NULL THEN
            NEW.stock_after_milli := NEW.stock_after::BIGINT * 1000;
        ELSE
            NEW.stock_after := qty_milli_floor(NEW.stock_after_milli);
        END IF;
    ELSE
        IF NEW.quantity_milli IS DISTINCT FROM OLD.quantity_milli THEN
            NEW.quantity := qty_milli_ceil(NEW.quantity_milli);
        ELSIF NEW.quantity IS DISTINCT FROM OLD.quantity THEN
            NEW.quantity_milli := NEW.quantity::BIGINT * 1000;
        END IF;
        IF NEW.stock_before_milli IS DISTINCT FROM OLD.stock_before_milli THEN
            NEW.stock_before := qty_milli_floor(NEW.stock_before_milli);
        ELSIF NEW.stock_before IS DISTINCT FROM OLD.stock_before THEN
            NEW.stock_before_milli := NEW.stock_before::BIGINT * 1000;
        END IF;
        IF NEW.stock_after_milli IS DISTINCT FROM OLD.stock_after_milli THEN
            NEW.stock_after := qty_milli_floor(NEW.stock_after_milli);
        ELSIF NEW.stock_after IS DISTINCT FROM OLD.stock_after THEN
            NEW.stock_after_milli := NEW.stock_after::BIGINT * 1000;
        END IF;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_inventory_movements_milli_sync ON inventory_movements;
CREATE TRIGGER trg_inventory_movements_milli_sync
    BEFORE INSERT OR UPDATE ON inventory_movements
    FOR EACH ROW EXECUTE FUNCTION sync_movement_milli();

-- 3.3 Líneas con una sola cantidad (`sale_items`, `sale_return_items`): entera = techo.
CREATE OR REPLACE FUNCTION sync_quantity_milli() RETURNS TRIGGER AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.quantity_milli IS NULL THEN
            NEW.quantity_milli := NEW.quantity::BIGINT * 1000;
        ELSE
            NEW.quantity := qty_milli_ceil(NEW.quantity_milli);
        END IF;
    ELSE
        IF NEW.quantity_milli IS DISTINCT FROM OLD.quantity_milli THEN
            NEW.quantity := qty_milli_ceil(NEW.quantity_milli);
        ELSIF NEW.quantity IS DISTINCT FROM OLD.quantity THEN
            NEW.quantity_milli := NEW.quantity::BIGINT * 1000;
        END IF;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_sale_items_milli_sync ON sale_items;
CREATE TRIGGER trg_sale_items_milli_sync
    BEFORE INSERT OR UPDATE ON sale_items
    FOR EACH ROW EXECUTE FUNCTION sync_quantity_milli();

DROP TRIGGER IF EXISTS trg_sale_return_items_milli_sync ON sale_return_items;
CREATE TRIGGER trg_sale_return_items_milli_sync
    BEFORE INSERT OR UPDATE ON sale_return_items
    FOR EACH ROW EXECUTE FUNCTION sync_quantity_milli();

-- 3.4 Ítems de informes de devolución del vendedor (cantidad, aceptada y vendida).
CREATE OR REPLACE FUNCTION sync_report_item_milli() RETURNS TRIGGER AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.quantity_milli IS NULL THEN
            NEW.quantity_milli := NEW.quantity::BIGINT * 1000;
        ELSE
            NEW.quantity := qty_milli_ceil(NEW.quantity_milli);
        END IF;
        IF NEW.accepted_qty_milli IS NULL THEN
            NEW.accepted_qty_milli := NEW.accepted_qty::BIGINT * 1000;
        ELSE
            NEW.accepted_qty := qty_milli_ceil(NEW.accepted_qty_milli);
        END IF;
        IF NEW.sold_qty_milli IS NULL THEN
            NEW.sold_qty_milli := NEW.sold_qty::BIGINT * 1000;
        ELSE
            NEW.sold_qty := qty_milli_ceil(NEW.sold_qty_milli);
        END IF;
    ELSE
        IF NEW.quantity_milli IS DISTINCT FROM OLD.quantity_milli THEN
            NEW.quantity := qty_milli_ceil(NEW.quantity_milli);
        ELSIF NEW.quantity IS DISTINCT FROM OLD.quantity THEN
            NEW.quantity_milli := NEW.quantity::BIGINT * 1000;
        END IF;
        IF NEW.accepted_qty_milli IS DISTINCT FROM OLD.accepted_qty_milli THEN
            NEW.accepted_qty := qty_milli_ceil(NEW.accepted_qty_milli);
        ELSIF NEW.accepted_qty IS DISTINCT FROM OLD.accepted_qty THEN
            NEW.accepted_qty_milli := NEW.accepted_qty::BIGINT * 1000;
        END IF;
        IF NEW.sold_qty_milli IS DISTINCT FROM OLD.sold_qty_milli THEN
            NEW.sold_qty := qty_milli_ceil(NEW.sold_qty_milli);
        ELSIF NEW.sold_qty IS DISTINCT FROM OLD.sold_qty THEN
            NEW.sold_qty_milli := NEW.sold_qty::BIGINT * 1000;
        END IF;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_seller_return_report_items_milli_sync ON seller_return_report_items;
CREATE TRIGGER trg_seller_return_report_items_milli_sync
    BEFORE INSERT OR UPDATE ON seller_return_report_items
    FOR EACH ROW EXECUTE FUNCTION sync_report_item_milli();

-- 3.5 Líneas de conteo físico: las enteras son el piso de las existencias.
CREATE OR REPLACE FUNCTION sync_stocktake_line_milli() RETURNS TRIGGER AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.expected_stock_milli IS NULL THEN
            NEW.expected_stock_milli := NEW.expected_stock::BIGINT * 1000;
        ELSE
            NEW.expected_stock := qty_milli_floor(NEW.expected_stock_milli);
        END IF;
        IF NEW.stock_at_count_milli IS NULL THEN
            NEW.stock_at_count_milli := NEW.stock_at_count::BIGINT * 1000;
        ELSE
            NEW.stock_at_count := qty_milli_floor(NEW.stock_at_count_milli);
        END IF;
        IF NEW.counted_stock_milli IS NULL THEN
            NEW.counted_stock_milli := NEW.counted_stock::BIGINT * 1000;
        ELSE
            NEW.counted_stock := qty_milli_floor(NEW.counted_stock_milli);
        END IF;
    ELSE
        IF NEW.expected_stock_milli IS DISTINCT FROM OLD.expected_stock_milli THEN
            NEW.expected_stock := qty_milli_floor(NEW.expected_stock_milli);
        ELSIF NEW.expected_stock IS DISTINCT FROM OLD.expected_stock THEN
            NEW.expected_stock_milli := NEW.expected_stock::BIGINT * 1000;
        END IF;
        IF NEW.stock_at_count_milli IS DISTINCT FROM OLD.stock_at_count_milli THEN
            NEW.stock_at_count := qty_milli_floor(NEW.stock_at_count_milli);
        ELSIF NEW.stock_at_count IS DISTINCT FROM OLD.stock_at_count THEN
            NEW.stock_at_count_milli := NEW.stock_at_count::BIGINT * 1000;
        END IF;
        IF NEW.counted_stock_milli IS DISTINCT FROM OLD.counted_stock_milli THEN
            NEW.counted_stock := qty_milli_floor(NEW.counted_stock_milli);
        ELSIF NEW.counted_stock IS DISTINCT FROM OLD.counted_stock THEN
            NEW.counted_stock_milli := NEW.counted_stock::BIGINT * 1000;
        END IF;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_stocktake_lines_milli_sync ON stocktake_lines;
CREATE TRIGGER trg_stocktake_lines_milli_sync
    BEFORE INSERT OR UPDATE ON stocktake_lines
    FOR EACH ROW EXECUTE FUNCTION sync_stocktake_line_milli();

-- ------------------------------------------------------------
-- 4. Restricciones (los triggers ya dejan las columnas llenas antes de validarlas)
-- ------------------------------------------------------------
ALTER TABLE product_variants ALTER COLUMN stock_milli SET NOT NULL;
ALTER TABLE inventory_movements
    ALTER COLUMN quantity_milli SET NOT NULL,
    ALTER COLUMN stock_before_milli SET NOT NULL,
    ALTER COLUMN stock_after_milli SET NOT NULL;
ALTER TABLE sale_items ALTER COLUMN quantity_milli SET NOT NULL;
ALTER TABLE sale_return_items ALTER COLUMN quantity_milli SET NOT NULL;
ALTER TABLE seller_return_report_items ALTER COLUMN quantity_milli SET NOT NULL;
ALTER TABLE stocktake_lines
    ALTER COLUMN expected_stock_milli SET NOT NULL,
    ALTER COLUMN stock_at_count_milli SET NOT NULL;

-- Solo una variante «Caja» puede tener existencias con decimales.
ALTER TABLE product_variants DROP CONSTRAINT IF EXISTS product_variants_milli_whole_unless_fractional;
ALTER TABLE product_variants
    ADD CONSTRAINT product_variants_milli_whole_unless_fractional
    CHECK (fractional OR stock_milli % 1000 = 0);

ALTER TABLE inventory_movements DROP CONSTRAINT IF EXISTS ck_inventory_movements_quantity_milli;
ALTER TABLE inventory_movements
    ADD CONSTRAINT ck_inventory_movements_quantity_milli CHECK (quantity_milli > 0);

ALTER TABLE sale_items DROP CONSTRAINT IF EXISTS ck_sale_items_quantity_milli;
ALTER TABLE sale_items
    ADD CONSTRAINT ck_sale_items_quantity_milli CHECK (quantity_milli > 0);

ALTER TABLE sale_return_items DROP CONSTRAINT IF EXISTS ck_sale_return_items_quantity_milli;
ALTER TABLE sale_return_items
    ADD CONSTRAINT ck_sale_return_items_quantity_milli CHECK (quantity_milli > 0);

ALTER TABLE seller_return_report_items DROP CONSTRAINT IF EXISTS ck_seller_return_report_items_quantity_milli;
ALTER TABLE seller_return_report_items
    ADD CONSTRAINT ck_seller_return_report_items_quantity_milli CHECK (quantity_milli > 0);

ALTER TABLE stocktake_lines DROP CONSTRAINT IF EXISTS ck_stocktake_lines_counted_milli;
ALTER TABLE stocktake_lines
    ADD CONSTRAINT ck_stocktake_lines_counted_milli
    CHECK (counted_stock_milli IS NULL OR counted_stock_milli >= 0);
