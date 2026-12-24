-- ADM-12: recepción parcial de compras. Una lista puede recibirse en varias entregas; cada entrega
-- queda anotada aquí (qué llegó, a qué costo, quién). `purchase_list_items.received_quantity` pasa a ser
-- el acumulado. Aditiva: las listas ya recibidas de una sola vez no tienen filas aquí.
CREATE TABLE IF NOT EXISTS purchase_receipts (
    id          SERIAL PRIMARY KEY,
    list_id     INT          NOT NULL REFERENCES purchase_lists (id) ON DELETE RESTRICT,
    received_by VARCHAR(100) NOT NULL DEFAULT 'system',
    received_at TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    units       INT          NOT NULL CHECK (units > 0),
    total_cost  BIGINT       NOT NULL DEFAULT 0 CHECK (total_cost >= 0),
    closed_list BOOLEAN      NOT NULL DEFAULT FALSE,
    -- [{item_id, variant_id, product_name, quantity, unit_cost}]
    lines       JSONB        NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_purchase_receipts_list ON purchase_receipts (list_id, received_at);
