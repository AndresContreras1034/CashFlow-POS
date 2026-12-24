-- ROL-01: qué hace cada día una persona del equipo (vendedor, entregador o ambos).
-- Sin fila = el rol de siempre (entregador si está vinculado a un entregador, si no vendedor).
-- No cambia ventas, nómina ni atribución: solo describe el día para el celular y la pantalla.
CREATE TABLE IF NOT EXISTS worker_day_roles (
    worker_id  TEXT        NOT NULL REFERENCES field_workers (id) ON DELETE CASCADE,
    weekday    SMALLINT    NOT NULL CHECK (weekday BETWEEN 1 AND 7),
    role       TEXT        NOT NULL CHECK (role IN ('seller', 'deliverer', 'both')),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (worker_id, weekday)
);
