-- ============================================================
-- MIGRACIÓN 049: sincronización por carpeta sincronizada de Google Drive
-- ============================================================
-- Solo transporte: la app lee archivos de una carpeta local (que Drive para
-- escritorio sincroniza) y los entrega a la importación de jornadas, que sigue
-- exigiendo confirmación humana. No guarda secretos ni credenciales.

CREATE TABLE drive_sync_settings (
    id             SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    root_dir       TEXT,
    last_check_at  TIMESTAMPTZ,
    last_error     TEXT,
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO drive_sync_settings (id) VALUES (1);

CREATE TABLE drive_sync_files (
    relative_path  TEXT NOT NULL,
    sha256         TEXT NOT NULL,
    export_ids     TEXT[] NOT NULL DEFAULT '{}',
    state          TEXT NOT NULL DEFAULT 'ready'
                   CHECK (state IN ('ready', 'processed', 'rejected', 'error')),
    first_seen_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    processed_at   TIMESTAMPTZ,
    error          TEXT,
    PRIMARY KEY (relative_path, sha256)
);
CREATE INDEX drive_sync_files_state_idx ON drive_sync_files (state);
CREATE INDEX drive_sync_files_sha_idx ON drive_sync_files (sha256);
