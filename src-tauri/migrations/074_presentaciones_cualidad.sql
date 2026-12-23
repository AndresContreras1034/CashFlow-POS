-- 074: la presentación pasa a ser una cualidad de la variante (se compra / se vende así).
-- SOLO aditiva: agrega dos columnas con valor por defecto constante a una tabla pequeña (066)
-- y una restricción. No mueve, borra ni renombra ninguna fila ni columna; no toca
-- product_variants, sale_items ni inventory_movements.
-- Reintentos seguros (IF NOT EXISTS / bloque condicional).

ALTER TABLE product_presentations
    ADD COLUMN IF NOT EXISTS for_purchase BOOLEAN NOT NULL DEFAULT TRUE,
    ADD COLUMN IF NOT EXISTS for_sale     BOOLEAN NOT NULL DEFAULT TRUE;

-- Conservar el comportamiento de hoy: sin código propio la presentación "solo existe en
-- el PC" y NUNCA viajó al celular, así que no se vende por cajas.
UPDATE product_presentations SET for_sale = FALSE WHERE barcode IS NULL AND for_sale;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_presentation_sale_needs_code') THEN
        ALTER TABLE product_presentations
            ADD CONSTRAINT ck_presentation_sale_needs_code
            CHECK (NOT for_sale OR barcode IS NOT NULL);
    END IF;
END $$;
