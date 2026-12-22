-- ============================================================
-- MIGRACIÓN 067: Informes de devolución que levanta el vendedor desde el celular
-- ============================================================
-- Solo agrega tablas nuevas: no modifica ninguna tabla existente. Sin llaves
-- foráneas hacia ventas, clientes ni devoluciones (el enlace a la devolución
-- creada, `sale_return_id`, es solo una referencia informativa).
--
-- Los informes viajan dentro de la jornada firmada (campo opcional
-- `returnReports`). El id UUID lo genera el celular: (device_id, report_id)
-- es único, así reimportar la misma jornada o el mismo informe no duplica.

CREATE TABLE seller_return_reports (
    id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    report_id      UUID         NOT NULL,
    device_id      VARCHAR(100) NOT NULL,
    export_id      VARCHAR(200) NOT NULL,
    worker_id      VARCHAR(100) NOT NULL,
    worker_name    VARCHAR(100) NOT NULL,
    store_id       VARCHAR(100),
    store_name     VARCHAR(150) NOT NULL,
    report_date    DATE         NOT NULL,
    reported_at    TIMESTAMPTZ  NOT NULL,
    reason_code    VARCHAR(20)  NOT NULL,
    note           VARCHAR(500),
    status         VARCHAR(12)  NOT NULL DEFAULT 'pendiente',
    sale_return_id BIGINT,
    handled_by     VARCHAR(100),
    handled_at     TIMESTAMPTZ,
    handled_note   VARCHAR(500),
    received_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_seller_return_reports UNIQUE (device_id, report_id),
    CONSTRAINT ck_seller_return_reports_reason
        CHECK (reason_code IN ('damaged', 'expired', 'order_error', 'store_closed', 'other')),
    CONSTRAINT ck_seller_return_reports_other_note
        CHECK (reason_code <> 'other' OR char_length(btrim(COALESCE(note, ''))) > 0),
    CONSTRAINT ck_seller_return_reports_status
        CHECK (status IN ('pendiente', 'atendido', 'descartado')),
    CONSTRAINT ck_seller_return_reports_handled
        CHECK ((status = 'pendiente') = (handled_at IS NULL)),
    CONSTRAINT ck_seller_return_reports_discard_note
        CHECK (status <> 'descartado' OR char_length(btrim(COALESCE(handled_note, ''))) > 0)
);

CREATE INDEX idx_seller_return_reports_status_date ON seller_return_reports (status, report_date DESC);
CREATE INDEX idx_seller_return_reports_worker ON seller_return_reports (worker_id, report_date DESC);

CREATE TABLE seller_return_report_items (
    id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    report_pk  BIGINT       NOT NULL REFERENCES seller_return_reports(id) ON DELETE CASCADE,
    product_id VARCHAR(100),
    name       VARCHAR(150) NOT NULL,
    quantity   INT          NOT NULL,
    CONSTRAINT ck_seller_return_report_items_qty CHECK (quantity > 0)
);

CREATE INDEX idx_seller_return_report_items_report ON seller_return_report_items (report_pk);

-- Informes que llegaron en una jornada pero no pasaron la validación: no
-- bloquean la jornada, quedan aquí con su motivo (`report_id` es el id recibido o `#posición`).
CREATE TABLE seller_return_report_rejections (
    id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    device_id   VARCHAR(100) NOT NULL,
    export_id   VARCHAR(200) NOT NULL,
    worker_id   VARCHAR(100) NOT NULL,
    worker_name VARCHAR(100) NOT NULL,
    report_id   VARCHAR(100) NOT NULL,
    reason      VARCHAR(300) NOT NULL,
    raw         JSONB,
    received_at TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_seller_return_report_rejections UNIQUE (device_id, export_id, report_id)
);
