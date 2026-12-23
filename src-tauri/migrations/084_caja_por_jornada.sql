-- ============================================================
-- MIGRACIÓN 084: Cuadre de caja por jornada del vendedor (ADM-01)
-- ============================================================
-- El celular manda en cada jornada `cash` (apertura, esperado, contado y nota). El PC lo
-- VALIDABA pero solo lo conservaba dentro del JSON de la jornada, y el tablero en modo
-- resumen lo ponía en NULL: nadie veía un faltante de caja. Esta tabla lo guarda aparte, por
-- celular y turno, para sumarlo y mostrarlo (ventas por día, cierre semanal, nómina).
--
-- Idempotente: la clave (device_id, shift_id) es única; reimportar la misma jornada, o una
-- jornada partida en lotes, no duplica nada. Aditiva: no toca ventas, stock ni jornadas
-- viejas; una jornada sin `cash` (null) simplemente no tiene fila.
--
-- `difference` = contado − esperado: negativo es FALTANTE, positivo es SOBRANTE.

CREATE TABLE IF NOT EXISTS workday_cash (
    id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    device_id        TEXT        NOT NULL,
    shift_id         TEXT        NOT NULL,
    -- Última exportación que trajo la caja (la más reciente por `exported_at` manda).
    export_id        TEXT        NOT NULL,
    exported_at      TIMESTAMPTZ,
    worker_id        TEXT        NOT NULL,
    -- Día del turno: los 10 primeros caracteres de `shift.opened_at` (mismo criterio que
    -- el tablero de jornadas y la nómina).
    workday          DATE        NOT NULL,
    opening_amount   BIGINT      NOT NULL CHECK (opening_amount >= 0),
    closing_expected BIGINT      NOT NULL CHECK (closing_expected >= 0),
    closing_counted  BIGINT      NOT NULL CHECK (closing_counted >= 0),
    difference       BIGINT GENERATED ALWAYS AS (closing_counted - closing_expected) STORED,
    notes            TEXT,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_workday_cash_shift UNIQUE (device_id, shift_id)
);

CREATE INDEX IF NOT EXISTS idx_workday_cash_day ON workday_cash (workday, worker_id);
CREATE INDEX IF NOT EXISTS idx_workday_cash_difference ON workday_cash (workday)
    WHERE difference <> 0;

-- Jornadas que ya estaban en el PC: se toma la ÚLTIMA recibida de cada turno. Cada fila se
-- procesa por separado: un dato raro de una jornada vieja se salta y NUNCA impide arrancar.
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN
        SELECT DISTINCT ON (x.device_id, x.shift_id)
               x.device_id, x.shift_id, x.export_id, x.worker_id, x.payload
          FROM workday_sales_imports x
         WHERE x.payload IS NOT NULL
           AND jsonb_typeof(x.payload -> 'cash') = 'object'
         ORDER BY x.device_id, x.shift_id, x.id DESC
    LOOP
        BEGIN
            INSERT INTO workday_cash
                (device_id, shift_id, export_id, exported_at, worker_id, workday,
                 opening_amount, closing_expected, closing_counted, notes)
            VALUES (
                r.device_id, r.shift_id, r.export_id,
                NULLIF(r.payload ->> 'exported_at', '')::timestamptz,
                r.worker_id,
                left(r.payload -> 'shift' ->> 'opened_at', 10)::date,
                (r.payload -> 'cash' ->> 'opening_amount')::bigint,
                (r.payload -> 'cash' ->> 'closing_expected')::bigint,
                (r.payload -> 'cash' ->> 'closing_counted')::bigint,
                left(NULLIF(btrim(r.payload -> 'cash' ->> 'notes'), ''), 500)
            )
            ON CONFLICT (device_id, shift_id) DO NOTHING;
        EXCEPTION WHEN OTHERS THEN
            NULL; -- dato ilegible en una jornada vieja: se omite, el resto sigue
        END;
    END LOOP;
END $$;
