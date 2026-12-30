-- ============================================================
-- MIGRACIÓN 102: identidad de la base y códigos sin repetirse
-- ============================================================
-- 1) Identidad permanente de ESTA base. Vive en la base (la conserva el respaldo y
--    la restauración). El inventario la lleva como `base_id` y la jornada del celular
--    la devuelve: así una jornada de otra base de datos no se mezcla con esta.
CREATE TABLE database_identity (
    id      SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    base_id UUID     NOT NULL DEFAULT gen_random_uuid()
);
INSERT INTO database_identity (id) VALUES (1);

-- 2) Una base nueva no vuelve a repartir los mismos códigos internos (20 + 10 dígitos
--    + verificador) que otra: la secuencia salta a un bloque al azar. Solo hacia
--    adelante; el bloque más alto (8.999.000.000) deja mil millones libres.
DO $$
DECLARE
    v_start BIGINT := (1 + floor(random() * 8999))::BIGINT * 1000000;
    v_last  BIGINT;
BEGIN
    SELECT last_value INTO v_last FROM internal_barcode_seq;
    IF v_start > v_last THEN
        PERFORM setval('internal_barcode_seq', v_start, FALSE);
    END IF;
END;
$$;

-- 3) El código de barras o SKU de una variante no puede ser (sin contar espacios)
--    el código de barras o SKU de OTRA: el celular identifica el producto por ese
--    texto y el inventario saldría con filas repetidas. Solo se revisa lo que se
--    escribe desde ahora: las bases que ya tienen repetidos no fallan.
CREATE INDEX idx_variants_barcode_trim
    ON product_variants (btrim(barcode, E' \t\r\n')) WHERE barcode IS NOT NULL;
CREATE INDEX idx_variants_sku_trim
    ON product_variants (btrim(sku, E' \t\r\n')) WHERE sku IS NOT NULL;

CREATE OR REPLACE FUNCTION ck_variant_code_unique_across() RETURNS trigger AS $$
DECLARE
    v_new TEXT;
    v_old TEXT;
BEGIN
    FOR v_new, v_old IN
        SELECT btrim(COALESCE(NEW.barcode, ''), E' \t\r\n'),
               CASE WHEN TG_OP = 'UPDATE' THEN btrim(COALESCE(OLD.barcode, ''), E' \t\r\n') END
        UNION ALL
        SELECT btrim(COALESCE(NEW.sku, ''), E' \t\r\n'),
               CASE WHEN TG_OP = 'UPDATE' THEN btrim(COALESCE(OLD.sku, ''), E' \t\r\n') END
    LOOP
        -- Guardar otra vez el mismo código (ficha ya repetida de antes) no es un cambio.
        IF v_new = '' OR v_new IS NOT DISTINCT FROM v_old THEN
            CONTINUE;
        END IF;
        IF EXISTS (SELECT 1 FROM product_variants o
                    WHERE o.id <> NEW.id AND o.barcode IS NOT NULL
                      AND btrim(o.barcode, E' \t\r\n') = v_new)
           OR EXISTS (SELECT 1 FROM product_variants o
                    WHERE o.id <> NEW.id AND o.sku IS NOT NULL
                      AND btrim(o.sku, E' \t\r\n') = v_new)
        THEN
            RAISE EXCEPTION 'El código % ya lo usa otro producto', v_new
                USING ERRCODE = 'unique_violation';
        END IF;
    END LOOP;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_variant_code_unique_across
    BEFORE INSERT OR UPDATE OF barcode, sku ON product_variants
    FOR EACH ROW EXECUTE FUNCTION ck_variant_code_unique_across();
