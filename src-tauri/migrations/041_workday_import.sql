-- ============================================================
-- MIGRACIÓN 041: Recepción de jornadas enviadas desde el celular
-- ============================================================

-- Un registro por archivo recibido. `result` guarda qué ventas entraron.
CREATE TABLE workday_sales_imports (
    id BIGSERIAL PRIMARY KEY,
    device_id TEXT NOT NULL,
    export_id TEXT NOT NULL,
    shift_id TEXT NOT NULL,
    worker_id TEXT NOT NULL,
    source_application TEXT NOT NULL,
    payload_sha256 TEXT NOT NULL,
    result JSONB NOT NULL DEFAULT '{}'::JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_workday_sales_imports_device_export
        UNIQUE (device_id, export_id)
);

CREATE TABLE imported_workday_sales (
    device_id TEXT NOT NULL,
    source_sale_id TEXT NOT NULL,
    source_export_id TEXT NOT NULL,
    sale_id INT NOT NULL REFERENCES sales(id) ON DELETE RESTRICT,
    source_invoice TEXT NOT NULL,
    imported_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (device_id, source_sale_id),
    FOREIGN KEY (device_id, source_export_id)
        REFERENCES workday_sales_imports (device_id, export_id)
        ON DELETE RESTRICT
);

-- Qué cliente del administrador corresponde a cada tienda creada en un celular.
CREATE TABLE workday_customers (
    device_id TEXT NOT NULL,
    customer_key TEXT NOT NULL,
    customer_id INT NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
    latitude DOUBLE PRECISION,
    longitude DOUBLE PRECISION,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (device_id, customer_key)
);

CREATE TABLE workday_visits (
    device_id TEXT NOT NULL,
    visit_id TEXT NOT NULL,
    export_id TEXT NOT NULL,
    worker_id TEXT NOT NULL,
    customer_id INT REFERENCES customers(id) ON DELETE RESTRICT,
    customer_name TEXT,
    arrived_at TIMESTAMPTZ NOT NULL,
    departed_at TIMESTAMPTZ,
    outcome TEXT NOT NULL
        CHECK (outcome IN ('invoiced', 'closed', 'no_sale', 'not_found', 'rescheduled')),
    no_sale_reason TEXT
        CHECK (no_sale_reason IN ('closed', 'has_stock', 'price', 'owner_absent', 'other')),
    notes TEXT,
    PRIMARY KEY (device_id, visit_id),
    FOREIGN KEY (device_id, export_id)
        REFERENCES workday_sales_imports (device_id, export_id)
        ON DELETE RESTRICT
);

CREATE INDEX idx_workday_visits_worker ON workday_visits (worker_id, arrived_at);
CREATE INDEX idx_workday_visits_customer ON workday_visits (customer_id)
    WHERE customer_id IS NOT NULL;
