CREATE TABLE workday_sales_imports (
    id BIGSERIAL PRIMARY KEY,
    device_id TEXT NOT NULL,
    export_id TEXT NOT NULL,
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
