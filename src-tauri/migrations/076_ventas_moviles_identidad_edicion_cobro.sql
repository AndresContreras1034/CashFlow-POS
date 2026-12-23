-- ============================================================
-- MIGRACIÓN 076: Identidad estable de la venta móvil, ediciones y método por defecto
-- ============================================================
-- Solo aditiva (columnas con valor por defecto, índices y una tabla nueva): no
-- reescribe `sales` ni borra nada. Se puede ejecutar dos veces sin error.
--
-- * imported_workday_sales.source_local_id: número local de la venta en el
--   celular (`local_id` de la jornada). Con (device_id, source_local_id) se
--   enlazan devoluciones y ediciones. Las ventas ya importadas se rellenan con
--   el sufijo numérico de su `source_sale_id` (`sale-<jornada>-<n>`); si el id
--   no tiene ese formato, queda NULL.
-- * sale_payments.method_source: 'explicit' = método elegido por quien vendió;
--   'default' = el celular no pidió método (pago `declared:false`, guardado
--   como efectivo): los informes lo muestran aparte («Pagado (sin método)»).
-- * mobile_sale_edits: ediciones de ventas hechas en el celular (se usa desde
--   el paso P3; aquí solo se crea).

ALTER TABLE imported_workday_sales
    ADD COLUMN IF NOT EXISTS source_local_id BIGINT,
    ADD COLUMN IF NOT EXISTS revision        INT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS last_edit_at    TIMESTAMPTZ;

UPDATE imported_workday_sales
   SET source_local_id = substring(source_sale_id FROM '-([0-9]+)$')::BIGINT
 WHERE source_local_id IS NULL
   AND source_sale_id ~ '-[0-9]{1,15}$';

CREATE INDEX IF NOT EXISTS idx_iws_local ON imported_workday_sales (device_id, source_local_id)
    WHERE source_local_id IS NOT NULL;

ALTER TABLE sale_payments
    ADD COLUMN IF NOT EXISTS method_source VARCHAR(8) NOT NULL DEFAULT 'explicit';
ALTER TABLE sale_payments DROP CONSTRAINT IF EXISTS ck_sale_payments_method_source;
ALTER TABLE sale_payments
    ADD CONSTRAINT ck_sale_payments_method_source CHECK (method_source IN ('explicit', 'default'));

CREATE TABLE IF NOT EXISTS mobile_sale_edits (
    id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    device_id       VARCHAR(100) NOT NULL,
    edit_id         VARCHAR(100) NOT NULL,
    export_id       VARCHAR(200) NOT NULL,
    worker_id       VARCHAR(100),
    worker_name     VARCHAR(100),
    source_local_id BIGINT       NOT NULL,
    sale_id         INT          REFERENCES sales(id) ON DELETE RESTRICT,   -- NULL si huérfana
    revision        INT          NOT NULL,
    edited_at       TIMESTAMPTZ  NOT NULL,
    reason_code     VARCHAR(10)  NOT NULL,
    note            VARCHAR(300),
    status          VARCHAR(12)  NOT NULL,
    status_note     VARCHAR(300),
    folded          BOOLEAN      NOT NULL DEFAULT FALSE,  -- venía dentro de la propia venta
    period_closed   BOOLEAN      NOT NULL DEFAULT FALSE,
    before_json     JSONB,
    after_json      JSONB,
    changes_json    JSONB,
    stock_delta     JSONB,
    base_delta      BIGINT       NOT NULL DEFAULT 0,
    payload         JSONB,       -- el elemento recibido (reintentos y huérfanas)
    decided_by      VARCHAR(100),
    decided_at      TIMESTAMPTZ,
    received_at     TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_mobile_sale_edits UNIQUE (device_id, edit_id),
    CONSTRAINT ck_mse_reason   CHECK (reason_code IN ('error', 'discount', 'payment', 'other')),
    CONSTRAINT ck_mse_status   CHECK (status IN ('applied', 'orphan', 'en_revision', 'rejected', 'superseded')),
    CONSTRAINT ck_mse_revision CHECK (revision >= 1)
);

CREATE INDEX IF NOT EXISTS idx_mse_sale   ON mobile_sale_edits (sale_id) WHERE sale_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_mse_status ON mobile_sale_edits (status) WHERE status IN ('orphan', 'en_revision');
CREATE INDEX IF NOT EXISTS idx_mse_orphan ON mobile_sale_edits (device_id, source_local_id) WHERE status = 'orphan';
