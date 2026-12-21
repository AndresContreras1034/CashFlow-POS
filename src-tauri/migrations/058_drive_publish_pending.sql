-- ============================================================
-- MIGRACIÓN 058: Publicación en Drive pendiente
-- ============================================================
-- Al crear o editar un trabajador, asignar tiendas o activar Drive, la app
-- publica la configuración y el inventario por vendedor. Si en ese momento no
-- se puede (Drive sin abrir, carpeta no disponible), el cambio queda marcado y
-- sale solo: reintento cada 15 minutos y al abrir la app.

ALTER TABLE drive_sync_settings
    ADD COLUMN publish_pending BOOLEAN NOT NULL DEFAULT FALSE;
