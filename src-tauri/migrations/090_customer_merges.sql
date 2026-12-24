-- ADM-14: fusión de clientes duplicados.
-- Los clientes no se borran: el duplicado queda inactivo y esta tabla recuerda en cuál se fundió, para
-- que un celular que todavía manda la tienda vieja («TDA:<id>») llegue al cliente que se conservó.
CREATE TABLE IF NOT EXISTS customer_merges (
    dropped_id INT PRIMARY KEY REFERENCES customers (id) ON DELETE RESTRICT,
    kept_id    INT NOT NULL REFERENCES customers (id) ON DELETE RESTRICT,
    merged_by  VARCHAR(100) NOT NULL DEFAULT 'sistema',
    merged_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    summary    JSONB,
    CONSTRAINT ck_customer_merges_distinct CHECK (dropped_id <> kept_id)
);
CREATE INDEX IF NOT EXISTS idx_customer_merges_kept ON customer_merges (kept_id);
