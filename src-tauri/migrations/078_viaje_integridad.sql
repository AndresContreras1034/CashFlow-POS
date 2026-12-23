-- 078 · Viaje: integridad e idempotencia (auditoría H-03, H-05 y H-08). Solo aditiva y re-ejecutable.

-- H-03: un mensaje del relé que el PC no pudo abrir queda como `unreadable` (no se confirma en
-- el relé, se avisa y se reintenta). El estado nuevo exige ampliar el CHECK de `drive_sync_files`.
ALTER TABLE drive_sync_files DROP CONSTRAINT IF EXISTS drive_sync_files_state_check;
ALTER TABLE drive_sync_files
    ADD CONSTRAINT drive_sync_files_state_check
    CHECK (state IN ('ready', 'processed', 'rejected', 'error', 'unreadable'));

-- H-05: resultados de entrega que el PC rechazó al recibir la jornada. Antes solo quedaba un
-- `tracing::warn` y el celular los daba por enviados. Igual que `seller_return_report_rejections`.
CREATE TABLE IF NOT EXISTS delivery_result_rejections (
    id              BIGSERIAL PRIMARY KEY,
    device_id       TEXT NOT NULL,
    export_id       TEXT NOT NULL,
    worker_id       TEXT NOT NULL,
    worker_name     TEXT,
    -- UUID del resultado en el celular, o `#n` / `#campo` si venía sin id utilizable.
    result_key      TEXT NOT NULL,
    result_id       UUID,
    sale_id         INT,
    status          TEXT,
    reason          TEXT NOT NULL,
    result_at       TIMESTAMPTZ,
    received_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    resolved_at     TIMESTAMPTZ,
    resolved_by     TEXT,
    resolution_note TEXT
);
-- Reimportar la misma jornada (o reenviar el resultado en otra) no duplica el rechazo.
CREATE UNIQUE INDEX IF NOT EXISTS uq_delivery_result_rejections_id
    ON delivery_result_rejections (device_id, result_id) WHERE result_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_delivery_result_rejections_pos
    ON delivery_result_rejections (device_id, export_id, result_key) WHERE result_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_delivery_result_rejections_open
    ON delivery_result_rejections (received_at DESC) WHERE resolved_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_delivery_result_rejections_worker
    ON delivery_result_rejections (worker_id, received_at DESC);

-- H-08: marca monotónica propia del contenido del inventario (`snapshot_seq` en el archivo). El
-- celular compara esta marca y no el nombre del archivo de Drive.
ALTER TABLE drive_sync_settings ADD COLUMN IF NOT EXISTS snapshot_seq BIGINT NOT NULL DEFAULT 0;
