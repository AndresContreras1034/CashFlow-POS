-- ============================================================
-- MIGRACIÓN 063: Devoluciones de venta ligadas a una ruta
-- ============================================================
-- Solo agrega tablas nuevas: no modifica ni recorre `sales`, `sale_items`
-- ni `inventory_movements`, así que no bloquea las tablas grandes.
--
-- INTEGRACIÓN PENDIENTE: `route_id` y `deliverer_id` se guardan como UUID
-- nullable SIN llave foránea porque las tablas de rutas y entregadores
-- (migración 061) viven en otra rama. Al fusionar 061 hay que añadir, en una
-- migración posterior:
--   ALTER TABLE sale_returns ADD CONSTRAINT fk_sale_returns_route
--       FOREIGN KEY (route_id) REFERENCES <tabla de rutas>(id) NOT VALID;
--   ALTER TABLE sale_returns ADD CONSTRAINT fk_sale_returns_deliverer
--       FOREIGN KEY (deliverer_id) REFERENCES <tabla de entregadores>(id) NOT VALID;
--   (y luego VALIDATE CONSTRAINT, que no bloquea escrituras).
-- `deliverer_name` es una foto del nombre al momento de devolver.

CREATE TABLE sale_returns (
    id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    -- Un reintento con la misma clave devuelve la devolución ya guardada.
    idempotency_key UUID NOT NULL UNIQUE,
    sale_id         INT  NOT NULL REFERENCES sales(id) ON DELETE RESTRICT,
    route_id        UUID,
    deliverer_id    UUID,
    deliverer_name  VARCHAR(100),
    return_date     DATE NOT NULL,
    reason_code     VARCHAR(20) NOT NULL,
    reason_note     VARCHAR(300),
    status          VARCHAR(10) NOT NULL DEFAULT 'confirmed',
    -- Totales en centésimas, con IVA incluido (mismas reglas que la venta).
    total_value     BIGINT NOT NULL,
    total_tax       BIGINT NOT NULL,
    total_units     INT    NOT NULL,
    created_by      VARCHAR(100) NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    voided_at       TIMESTAMPTZ,
    void_reason     VARCHAR(200),
    voided_by       VARCHAR(100),
    CONSTRAINT ck_sale_returns_reason
        CHECK (reason_code IN ('damaged', 'expired', 'order_error', 'store_closed', 'other')),
    CONSTRAINT ck_sale_returns_other_note
        CHECK (reason_code <> 'other' OR char_length(btrim(COALESCE(reason_note, ''))) > 0),
    CONSTRAINT ck_sale_returns_status CHECK (status IN ('confirmed', 'voided')),
    CONSTRAINT ck_sale_returns_amounts
        CHECK (total_value >= 0 AND total_tax >= 0 AND total_tax <= total_value AND total_units > 0),
    CONSTRAINT ck_sale_returns_void
        CHECK ((status = 'voided') = (voided_at IS NOT NULL))
);

CREATE INDEX idx_sale_returns_sale ON sale_returns (sale_id);
CREATE INDEX idx_sale_returns_date ON sale_returns (return_date);
CREATE INDEX idx_sale_returns_route ON sale_returns (route_id) WHERE route_id IS NOT NULL;
CREATE INDEX idx_sale_returns_deliverer_date
    ON sale_returns (deliverer_id, return_date) WHERE deliverer_id IS NOT NULL;

CREATE TABLE sale_return_items (
    id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    return_id    BIGINT NOT NULL REFERENCES sale_returns(id) ON DELETE RESTRICT,
    sale_item_id INT    NOT NULL REFERENCES sale_items(id) ON DELETE RESTRICT,
    variant_id   INT    NOT NULL REFERENCES product_variants(id) ON DELETE RESTRICT,
    quantity     INT    NOT NULL,
    -- 'restock': vuelve al stock. 'waste': merma (no se repone).
    destination  VARCHAR(10) NOT NULL,
    value        BIGINT NOT NULL,
    tax          BIGINT NOT NULL,
    CONSTRAINT ck_sale_return_items_qty CHECK (quantity > 0),
    CONSTRAINT ck_sale_return_items_destination CHECK (destination IN ('restock', 'waste')),
    CONSTRAINT ck_sale_return_items_amounts CHECK (value >= 0 AND tax >= 0 AND tax <= value),
    CONSTRAINT uq_sale_return_items_line UNIQUE (return_id, sale_item_id)
);

CREATE INDEX idx_sale_return_items_sale_item ON sale_return_items (sale_item_id);
