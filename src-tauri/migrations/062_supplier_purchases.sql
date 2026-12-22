-- ============================================================
-- MIGRACIÓN 062: Facturas de compra a proveedores
-- ============================================================
-- Solo tablas nuevas (aditiva): no toca ni bloquea tablas existentes.
-- El movimiento de inventario se enlaza con la columna ya existente
-- inventory_movements.purchase_id (sin FK ni índice nuevos para no
-- bloquear esa tabla, que puede ser grande).
-- La deuda con el proveedor reutiliza `debts` (cuentas por pagar);
-- debt_id queda NULL cuando la compra se registra como pagada.
-- Importes en BIGINT (centésimas), igual que el resto del sistema.

CREATE TABLE supplier_purchases (
    id               SERIAL PRIMARY KEY,
    supplier_id      INT          NOT NULL REFERENCES suppliers(id) ON DELETE RESTRICT,
    invoice_number   VARCHAR(60),
    purchased_on     DATE         NOT NULL,
    payment_status   VARCHAR(10)  NOT NULL,
    due_on           DATE,
    total            BIGINT       NOT NULL,
    notes            TEXT,
    status           VARCHAR(10)  NOT NULL DEFAULT 'confirmed',
    debt_id          INT          REFERENCES debts(id) ON DELETE RESTRICT,
    idempotency_key  UUID         NOT NULL,
    created_by       VARCHAR(100) NOT NULL DEFAULT 'system',
    created_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    voided_at        TIMESTAMPTZ,
    voided_by        VARCHAR(100),
    void_reason      TEXT,

    CONSTRAINT uq_supplier_purchases_key UNIQUE (idempotency_key),
    CONSTRAINT ck_supplier_purchases_status CHECK (status IN ('confirmed', 'voided')),
    CONSTRAINT ck_supplier_purchases_payment CHECK (payment_status IN ('paid', 'pending')),
    CONSTRAINT ck_supplier_purchases_total CHECK (total >= 0),
    CONSTRAINT ck_supplier_purchases_invoice
        CHECK (invoice_number IS NULL OR char_length(btrim(invoice_number)) > 0),
    CONSTRAINT ck_supplier_purchases_void
        CHECK ((status = 'voided') = (voided_at IS NOT NULL))
);

-- Una misma factura de un proveedor no se registra dos veces (las anuladas no cuentan).
CREATE UNIQUE INDEX uq_supplier_purchases_invoice
    ON supplier_purchases (supplier_id, lower(btrim(invoice_number)))
    WHERE invoice_number IS NOT NULL AND status = 'confirmed';
CREATE INDEX idx_supplier_purchases_supplier
    ON supplier_purchases (supplier_id, purchased_on DESC, id DESC);

CREATE TABLE supplier_purchase_items (
    id            SERIAL PRIMARY KEY,
    purchase_id   INT          NOT NULL REFERENCES supplier_purchases(id) ON DELETE RESTRICT,
    variant_id    INT          NOT NULL REFERENCES product_variants(id) ON DELETE RESTRICT,
    product_name  VARCHAR(200) NOT NULL,
    quantity      INT          NOT NULL,
    unit_cost     BIGINT       NOT NULL,
    line_total    BIGINT       NOT NULL,
    cost_before   BIGINT       NOT NULL,
    cost_after    BIGINT       NOT NULL,

    CONSTRAINT ck_supplier_purchase_items_qty CHECK (quantity BETWEEN 1 AND 100000),
    CONSTRAINT ck_supplier_purchase_items_cost CHECK (unit_cost >= 0),
    CONSTRAINT ck_supplier_purchase_items_total CHECK (line_total >= 0),
    CONSTRAINT uq_supplier_purchase_items_variant UNIQUE (purchase_id, variant_id)
);
CREATE INDEX idx_supplier_purchase_items_purchase ON supplier_purchase_items (purchase_id);
CREATE INDEX idx_supplier_purchase_items_variant ON supplier_purchase_items (variant_id);
