-- ============================================================
-- MIGRACIÓN 072: Fiados (lo que los clientes le deben al negocio)
-- ============================================================
-- Solo agrega tablas nuevas: no toca ventas, clientes ni deudas (`debts`, que
-- sigue siendo lo que el NEGOCIO debe). Importes en centésimas, sin IVA.
--
-- Un fiado es la parte de una venta que el cliente quedó debiendo. Nace en el
-- PC (origin='pc') o llega del celular dentro de la jornada firmada, campo
-- opcional `creditSales` (origin='movil'). (device_id, source_credit_id) es
-- único: reimportar la misma jornada o el mismo fiado no duplica.
-- Los abonos llegan en `creditPayments`; (device_id, source_payment_id) es único.

CREATE TABLE fiados (
    id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    origin           VARCHAR(5)   NOT NULL DEFAULT 'pc',
    device_id        VARCHAR(100),
    source_credit_id VARCHAR(100),
    export_id        VARCHAR(200),
    worker_id        VARCHAR(100),
    worker_name      VARCHAR(100),
    -- Cliente del PC. NULL solo si la tienda del celular aún no está vinculada.
    customer_id      INT          REFERENCES customers(id) ON DELETE RESTRICT,
    store_key        VARCHAR(100),
    store_name       VARCHAR(150) NOT NULL,
    -- Venta de la que nace (referencia informativa, sin llave foránea).
    source_sale_id   VARCHAR(100),
    credit_date      DATE         NOT NULL,
    due_date         DATE,
    total            BIGINT       NOT NULL,
    note             VARCHAR(500),
    status           VARCHAR(8)   NOT NULL DEFAULT 'active',
    voided_at        TIMESTAMPTZ,
    void_reason      VARCHAR(200),
    voided_by        VARCHAR(100),
    created_by       VARCHAR(100) NOT NULL DEFAULT 'sistema',
    created_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_fiados_source UNIQUE (device_id, source_credit_id),
    CONSTRAINT ck_fiados_origin CHECK (origin IN ('pc', 'movil')),
    CONSTRAINT ck_fiados_movil_source
        CHECK (origin = 'pc' OR (device_id IS NOT NULL AND source_credit_id IS NOT NULL)),
    CONSTRAINT ck_fiados_pc_customer CHECK (origin = 'movil' OR customer_id IS NOT NULL),
    CONSTRAINT ck_fiados_total CHECK (total > 0),
    CONSTRAINT ck_fiados_due CHECK (due_date IS NULL OR due_date >= credit_date),
    CONSTRAINT ck_fiados_status CHECK (status IN ('active', 'voided')),
    CONSTRAINT ck_fiados_void CHECK ((status = 'voided') = (voided_at IS NOT NULL))
);

CREATE INDEX idx_fiados_customer ON fiados (customer_id) WHERE customer_id IS NOT NULL;
CREATE INDEX idx_fiados_worker   ON fiados (worker_id) WHERE worker_id IS NOT NULL;
CREATE INDEX idx_fiados_due      ON fiados (due_date) WHERE status = 'active';

CREATE TABLE fiado_payments (
    id                BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    fiado_id          BIGINT       NOT NULL REFERENCES fiados(id) ON DELETE RESTRICT,
    origin            VARCHAR(5)   NOT NULL DEFAULT 'pc',
    device_id         VARCHAR(100),
    source_payment_id VARCHAR(100),
    amount            BIGINT       NOT NULL,
    method            VARCHAR(8)   NOT NULL DEFAULT 'cash',
    paid_at           TIMESTAMPTZ  NOT NULL,
    -- Quién recibió el dinero (trabajador del celular o administrador).
    received_by       VARCHAR(100),
    note              VARCHAR(300),
    status            VARCHAR(8)   NOT NULL DEFAULT 'active',
    voided_at         TIMESTAMPTZ,
    void_reason       VARCHAR(200),
    voided_by         VARCHAR(100),
    created_by        VARCHAR(100) NOT NULL DEFAULT 'sistema',
    created_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_fiado_payments_source UNIQUE (device_id, source_payment_id),
    CONSTRAINT ck_fiado_payments_origin CHECK (origin IN ('pc', 'movil')),
    CONSTRAINT ck_fiado_payments_amount CHECK (amount > 0),
    CONSTRAINT ck_fiado_payments_method CHECK (method IN ('cash', 'transfer', 'card')),
    CONSTRAINT ck_fiado_payments_status CHECK (status IN ('active', 'voided')),
    CONSTRAINT ck_fiado_payments_void CHECK ((status = 'voided') = (voided_at IS NOT NULL))
);

CREATE INDEX idx_fiado_payments_fiado ON fiado_payments (fiado_id);

-- Los abonos vigentes nunca pueden superar el fiado, ni siquiera por dos
-- abonos simultáneos: se bloquea la fila del fiado antes de sumar.
CREATE OR REPLACE FUNCTION fiado_payments_guard() RETURNS trigger AS $$
DECLARE
    v_total BIGINT;
    v_status TEXT;
    v_paid BIGINT;
BEGIN
    IF NEW.status <> 'active' THEN
        RETURN NEW;
    END IF;
    SELECT total, status INTO v_total, v_status FROM fiados WHERE id = NEW.fiado_id FOR UPDATE;
    IF v_status <> 'active' THEN
        RAISE EXCEPTION 'El fiado está anulado: no recibe abonos';
    END IF;
    SELECT COALESCE(SUM(amount), 0) INTO v_paid FROM fiado_payments
     WHERE fiado_id = NEW.fiado_id AND status = 'active' AND id IS DISTINCT FROM NEW.id;
    IF v_paid + NEW.amount > v_total THEN
        RAISE EXCEPTION 'El abono supera el saldo del fiado';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_fiado_payments_guard
    BEFORE INSERT OR UPDATE OF amount, status ON fiado_payments
    FOR EACH ROW EXECUTE FUNCTION fiado_payments_guard();

-- Elementos de `creditSales` / `creditPayments` que no pasaron la validación:
-- no bloquean la jornada, quedan aquí con su motivo.
CREATE TABLE fiado_import_rejections (
    id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    device_id   VARCHAR(100) NOT NULL,
    export_id   VARCHAR(200) NOT NULL,
    kind        VARCHAR(8)   NOT NULL,
    item_id     VARCHAR(100) NOT NULL,
    worker_name VARCHAR(100),
    reason      VARCHAR(300) NOT NULL,
    raw         JSONB,
    received_at TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_fiado_import_rejections UNIQUE (device_id, export_id, kind, item_id),
    CONSTRAINT ck_fiado_import_rejections_kind CHECK (kind IN ('credit', 'payment', 'field'))
);
