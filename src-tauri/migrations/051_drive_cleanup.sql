-- Limpieza diaria de la carpeta sincronizada: cuándo corrió y qué hizo.
ALTER TABLE drive_sync_settings
    ADD COLUMN last_cleanup_at      TIMESTAMPTZ,
    ADD COLUMN last_cleanup_summary TEXT;
