-- ============================================================
-- MIGRACIÓN 046: Equipo de ruta (trabajadores, tiendas y jornadas)
-- ============================================================

-- `id` es el mismo `worker.id` que envía el celular en cada jornada.
CREATE TABLE field_workers (
    id         TEXT PRIMARY KEY,
    name       VARCHAR(100) NOT NULL,
    role       VARCHAR(100) NOT NULL DEFAULT 'Vendedor de ruta',
    is_active  BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT ck_field_workers_id CHECK (char_length(btrim(id)) > 0),
    CONSTRAINT ck_field_workers_name CHECK (char_length(btrim(name)) > 0)
);

-- Las tiendas de ruta son los clientes; cada una la atiende un trabajador.
CREATE TABLE route_assignments (
    customer_id INT PRIMARY KEY REFERENCES customers(id) ON DELETE RESTRICT,
    worker_id   TEXT NOT NULL REFERENCES field_workers(id) ON DELETE RESTRICT,
    assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE field_absences (
    worker_id TEXT NOT NULL REFERENCES field_workers(id) ON DELETE RESTRICT,
    day       DATE NOT NULL,
    PRIMARY KEY (worker_id, day)
);

-- La jornada tal como llegó (sin la firma), para el panel.
ALTER TABLE workday_sales_imports ADD COLUMN payload JSONB;

CREATE INDEX idx_workday_imports_shift_day
    ON workday_sales_imports ((left(payload -> 'shift' ->> 'opened_at', 10)));

-- Trabajadores de jornadas recibidas antes de esta migración.
INSERT INTO field_workers (id, name)
SELECT DISTINCT worker_id, left(worker_id, 100)
FROM workday_sales_imports
WHERE btrim(worker_id) <> '';
