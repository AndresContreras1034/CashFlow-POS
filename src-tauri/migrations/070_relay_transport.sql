-- ============================================================
-- MIGRACIÓN 070: relé en internet como segundo transporte de sincronización
-- ============================================================
-- Aditiva. Drive sigue siendo el transporte predeterminado ('drive'): una
-- instalación existente no cambia. Aquí NO se guarda ninguna clave: las claves
-- del PC viven en el Administrador de credenciales de Windows.

ALTER TABLE drive_sync_settings
    ADD COLUMN transport_mode      TEXT NOT NULL DEFAULT 'drive'
        CHECK (transport_mode IN ('drive', 'relay', 'both')),
    ADD COLUMN relay_url           TEXT,
    ADD COLUMN relay_device_id     TEXT,
    ADD COLUMN relay_since         BIGINT NOT NULL DEFAULT 0 CHECK (relay_since >= 0),
    ADD COLUMN relay_store_epoch   TEXT,
    ADD COLUMN relay_epoch_alert   BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN relay_last_ok_at    TIMESTAMPTZ,
    ADD COLUMN relay_last_error    TEXT,
    ADD COLUMN relay_fail_streak   INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN relay_poll_day      DATE,
    ADD COLUMN relay_poll_count    INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN relay_request_count INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN relay_store_kind    TEXT,
    ADD COLUMN relay_store_expires_at BIGINT,
    ADD COLUMN relay_status_at     TIMESTAMPTZ,
    ADD COLUMN relay_paused_until  BIGINT;
