-- 075: detalle por presentación de las líneas de una factura de compra (SOLO aditiva).
-- supplier_purchase_items NO se modifica: sigue guardando unidades, costo unitario y total
-- de la línea. Esta tabla nueva conserva CÓMO se compró (3 cajas × 12, a $10.000 la caja).
-- Las compras anteriores (062) no tienen filas aquí y se ven exactamente como hoy.
-- Reintentos seguros (IF NOT EXISTS). Sin ON DELETE CASCADE: nada se borra, se anula.

CREATE TABLE IF NOT EXISTS supplier_purchase_item_packs (
    id                INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    purchase_item_id  INT         NOT NULL REFERENCES supplier_purchase_items(id) ON DELETE RESTRICT,
    presentation_id   INT         NOT NULL REFERENCES product_presentations(id)   ON DELETE RESTRICT,
    -- Foto al momento de comprar: si luego renombran o cambian la presentación, la factura no cambia.
    presentation_name VARCHAR(80) NOT NULL,
    packs             INT         NOT NULL,   -- cuántas cajas/presentaciones
    units_each        INT         NOT NULL,   -- unidades por presentación EN ESE MOMENTO
    pack_cost         BIGINT      NOT NULL,   -- costo por presentación (centésimas)
    line_total        BIGINT      NOT NULL,   -- packs × pack_cost, exacto
    CONSTRAINT ck_item_packs_packs CHECK (packs BETWEEN 1 AND 100000),
    CONSTRAINT ck_item_packs_units CHECK (units_each BETWEEN 2 AND 100000),
    CONSTRAINT ck_item_packs_cost  CHECK (pack_cost >= 0 AND line_total >= 0),
    CONSTRAINT uq_item_packs_pair  UNIQUE (purchase_item_id, presentation_id)
);

CREATE INDEX IF NOT EXISTS idx_item_packs_item
    ON supplier_purchase_item_packs (purchase_item_id);
CREATE INDEX IF NOT EXISTS idx_item_packs_presentation
    ON supplier_purchase_item_packs (presentation_id);
