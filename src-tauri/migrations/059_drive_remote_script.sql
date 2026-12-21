-- ============================================================
-- MIGRACIÓN 059: Conexión directa con Drive (Apps Script)
-- ============================================================
-- Dirección del script publicado (no es secreta). La CLAVE no se guarda en la
-- base: va solo en el Administrador de credenciales de Windows. Con esta
-- dirección puesta, el PC habla con Drive por internet y no necesita «Drive
-- para escritorio»; sin ella, sigue la carpeta local (root_dir) como siempre.

ALTER TABLE drive_sync_settings
    ADD COLUMN remote_url TEXT;
