-- ============================================================
-- MIGRACIÓN 045: copia de cada backup en una segunda carpeta
-- ============================================================
-- Una carpeta sincronizada con la nube (OneDrive, Google Drive), una USB o
-- una carpeta de red. Saca los backups del equipo aunque pesen más de lo que
-- admite un adjunto de correo.

ALTER TABLE backup_settings
    ADD COLUMN mirror_dir        TEXT,
    ADD COLUMN mirror_last_ok_at TIMESTAMPTZ,
    ADD COLUMN mirror_last_error TEXT;
