-- ============================================================
-- MIGRACIÓN 050: publicación automática del PC hacia los celulares (Drive)
-- ============================================================
ALTER TABLE drive_sync_settings
    ADD COLUMN publish_daily        BOOLEAN NOT NULL DEFAULT TRUE,
    ADD COLUMN publish_time         TEXT    NOT NULL DEFAULT '06:00'
        CHECK (publish_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
    ADD COLUMN last_daily_on        DATE,
    ADD COLUMN last_publish_at      TIMESTAMPTZ,
    ADD COLUMN last_publish_summary TEXT,
    ADD COLUMN last_publish_error   TEXT;

-- Último contenido publicado por destino (general, vendedor o configuración):
-- solo se vuelve a publicar si el hash cambia.
CREATE TABLE drive_publish_targets (
    target        TEXT PRIMARY KEY,
    sha256        TEXT NOT NULL,
    relative_path TEXT NOT NULL,
    published_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
