-- ============================================================
-- MIGRACIÓN 077: Devoluciones atribuidas a una venta y motivo «regret»
-- ============================================================
-- Solo aditiva: columnas con valor por defecto o nulas, índices y un CHECK
-- ampliado (un motivo más). Se puede ejecutar dos veces sin error.
--
-- El informe del vendedor (067/073) gana: tipo (`return` | `regret`), la venta
-- de origen que declaró el celular (`sale_local_id`, `sale_invoice`,
-- `sale_created_at`, `sale_total`) y el estado de su enlace con una venta del
-- PC (`sale_link`: none | pending | linked | mismatch). `sale_id` es
-- informativo, sin llave foránea (igual que 067).

ALTER TABLE seller_return_reports
    ADD COLUMN IF NOT EXISTS kind            VARCHAR(8)  NOT NULL DEFAULT 'return',
    ADD COLUMN IF NOT EXISTS sale_id         INT,
    ADD COLUMN IF NOT EXISTS sale_local_id   BIGINT,
    ADD COLUMN IF NOT EXISTS sale_invoice    VARCHAR(100),
    ADD COLUMN IF NOT EXISTS sale_created_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS sale_total      BIGINT,
    ADD COLUMN IF NOT EXISTS sale_link       VARCHAR(10) NOT NULL DEFAULT 'none',
    ADD COLUMN IF NOT EXISTS linked_by       VARCHAR(100),
    ADD COLUMN IF NOT EXISTS linked_at       TIMESTAMPTZ;

ALTER TABLE seller_return_reports DROP CONSTRAINT IF EXISTS ck_srr_kind;
ALTER TABLE seller_return_reports DROP CONSTRAINT IF EXISTS ck_srr_link;
ALTER TABLE seller_return_reports DROP CONSTRAINT IF EXISTS ck_srr_linked;
ALTER TABLE seller_return_reports
    ADD CONSTRAINT ck_srr_kind   CHECK (kind IN ('return', 'regret')),
    ADD CONSTRAINT ck_srr_link   CHECK (sale_link IN ('none', 'pending', 'linked', 'mismatch')),
    ADD CONSTRAINT ck_srr_linked CHECK (sale_link <> 'linked' OR sale_id IS NOT NULL);

-- Motivo nuevo «regret» (el comprador se arrepintió): mismo CHECK de 067, un valor más.
ALTER TABLE seller_return_reports DROP CONSTRAINT IF EXISTS ck_seller_return_reports_reason;
ALTER TABLE seller_return_reports
    ADD CONSTRAINT ck_seller_return_reports_reason
        CHECK (reason_code IN ('damaged', 'expired', 'order_error', 'store_closed', 'other', 'regret'));

-- Unidades vendidas de ese producto en la venta enlazada (NULL = sin venta).
ALTER TABLE seller_return_report_items
    ADD COLUMN IF NOT EXISTS sold_qty INT;

CREATE INDEX IF NOT EXISTS idx_srr_sale ON seller_return_reports (sale_id) WHERE sale_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_srr_pending_link ON seller_return_reports (device_id, sale_local_id)
    WHERE sale_link = 'pending';

-- Devolución de dinero que nace de un informe ya validado (el stock subió al
-- validar: no se repone dos veces).
ALTER TABLE sale_returns
    ADD COLUMN IF NOT EXISTS source_report_id  BIGINT,
    ADD COLUMN IF NOT EXISTS stock_from_report BOOLEAN NOT NULL DEFAULT FALSE;
