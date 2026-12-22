-- ============================================================
-- MIGRACIÓN 066: Presentaciones de venta (caja, media caja, cuarto...)
-- ============================================================
-- Solo agrega tablas nuevas: no modifica ni recorre `product_variants`,
-- `sale_items` ni `inventory_movements`, así que no bloquea las tablas grandes
-- y un producto sin presentaciones funciona exactamente igual que antes.
--
-- El stock sigue contándose en la unidad base de la variante. Una presentación
-- solo dice cuántas unidades base contiene (`units`) y a qué precio se vende.
-- Todos los importes van en centésimas (como el resto de la app), SIN IVA.
-- (Los reintentos de la migración son seguros: usa IF NOT EXISTS.)

CREATE TABLE IF NOT EXISTS product_presentations (
    id            INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    variant_id    INT          NOT NULL REFERENCES product_variants(id) ON DELETE RESTRICT,
    name          VARCHAR(80)  NOT NULL,
    -- Tipo para ordenar y mostrar: caja, media, cuarto, paquete u otro.
    kind          VARCHAR(10)  NOT NULL DEFAULT 'otro',
    -- Unidades base que contiene (siempre entero; ver CHECK).
    units         INT          NOT NULL,
    -- Código propio para el celular. NULL = solo existe en el PC.
    barcode       VARCHAR(100),
    -- Regla de precio: 'unidad' (precio unitario × unidades), 'caja' (a partir
    -- del precio de otra presentación) o 'manual' (precio fijo del administrador).
    price_rule    VARCHAR(10)  NOT NULL DEFAULT 'manual',
    reference_id  INT          REFERENCES product_presentations(id) ON DELETE RESTRICT,
    -- Ajuste porcentual en puntos base (100 = +1 %; negativo = descuento).
    adjust_bps    INT          NOT NULL DEFAULT 0,
    -- Redondeo del precio calculado al múltiplo más cercano (centésimas).
    rounding_step BIGINT       NOT NULL DEFAULT 1,
    -- Precio vigente (resultado de la regla al guardar o recalcular).
    price         BIGINT       NOT NULL,
    is_active     BOOLEAN      NOT NULL DEFAULT TRUE,
    created_by    VARCHAR(100),
    created_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    CONSTRAINT ck_presentation_units CHECK (units BETWEEN 2 AND 100000),
    CONSTRAINT ck_presentation_price CHECK (price >= 0),
    CONSTRAINT ck_presentation_kind
        CHECK (kind IN ('caja', 'media', 'cuarto', 'paquete', 'otro')),
    CONSTRAINT ck_presentation_rule CHECK (price_rule IN ('unidad', 'caja', 'manual')),
    CONSTRAINT ck_presentation_reference
        CHECK ((price_rule = 'caja') = (reference_id IS NOT NULL)),
    CONSTRAINT ck_presentation_adjust CHECK (adjust_bps BETWEEN -9000 AND 100000),
    CONSTRAINT ck_presentation_step CHECK (rounding_step >= 1)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_presentation_barcode
    ON product_presentations (barcode) WHERE barcode IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_presentation_active_name
    ON product_presentations (variant_id, lower(name)) WHERE is_active;
CREATE INDEX IF NOT EXISTS idx_presentations_variant ON product_presentations (variant_id);

-- Qué presentación se vendió en cada venta importada, para reportes y
-- trazabilidad. `sale_items` guarda la venta en unidades base (cantidades y
-- precios exactos); esta tabla conserva cómo se vendió.
CREATE TABLE IF NOT EXISTS sale_presentation_lines (
    id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    sale_id         INT          NOT NULL REFERENCES sales(id) ON DELETE RESTRICT,
    presentation_id INT          NOT NULL REFERENCES product_presentations(id) ON DELETE RESTRICT,
    presentation_name VARCHAR(80) NOT NULL,
    quantity        INT          NOT NULL CHECK (quantity > 0),
    units_each      INT          NOT NULL CHECK (units_each >= 2),
    unit_price      BIGINT       NOT NULL CHECK (unit_price >= 0),
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_sale_presentation_lines_sale ON sale_presentation_lines (sale_id);
