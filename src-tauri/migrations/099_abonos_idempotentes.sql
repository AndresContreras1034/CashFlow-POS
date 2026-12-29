-- ============================================================
-- MIGRACIÓN 099: Abonos de fiado sin duplicar por reintento (H4)
-- ============================================================
-- Repetir la misma orden (reintento, respuesta que se perdió) registraba OTRO
-- abono. La pantalla manda ahora una clave por orden; aquí queda la clave con
-- lo que se pidió y lo que se respondió, en la misma transacción del abono: si
-- el abono falla, la clave tampoco queda y se puede reintentar.
-- Tabla aparte (y no una columna en fiado_payments) porque un abono por cliente
-- crea varios abonos con una sola orden. Solo agrega: no toca abonos existentes.

CREATE TABLE fiado_payment_requests (
    idempotency_key UUID        PRIMARY KEY,
    kind            VARCHAR(8)  NOT NULL,
    -- Fiado (kind = 'fiado') o cliente (kind = 'customer') que recibe el abono.
    target_id       BIGINT      NOT NULL,
    amount          BIGINT      NOT NULL,
    method          VARCHAR(8)  NOT NULL,
    result          JSONB,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT ck_fiado_payment_requests_kind CHECK (kind IN ('fiado', 'customer')),
    CONSTRAINT ck_fiado_payment_requests_amount CHECK (amount > 0)
);
