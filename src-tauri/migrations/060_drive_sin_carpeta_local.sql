-- ============================================================
-- MIGRACIÓN 060: Drive solo por conexión directa
-- ============================================================
-- La carpeta local de «Drive para escritorio» ya no existe: la sincronización
-- usa solo la dirección del script (remote_url). La columna root_dir quedó sin
-- uso (las migraciones 049 y 056 que la mencionan ya se aplicaron antes).

ALTER TABLE drive_sync_settings
    DROP COLUMN IF EXISTS root_dir;
