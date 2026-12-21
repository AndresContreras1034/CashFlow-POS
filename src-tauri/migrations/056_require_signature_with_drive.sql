-- ============================================================
-- MIGRACIÓN 056: Exigir firma de jornadas si ya se usa Drive
-- ============================================================
-- Con la carpeta de Drive, cualquiera con acceso a ella podría dejar un
-- archivo de jornada falso. En equipos que ya sincronizan con Drive se
-- exige firma. (Al activar Drive por primera vez, la app lo hace sola.)
-- Se puede volver a desactivar desde el panel de sincronización.

UPDATE workday_sync_policy
SET require_signature = TRUE,
    updated_by        = 'migración 056',
    updated_at        = NOW()
WHERE id = 1
  AND require_signature = FALSE
  AND EXISTS (
      SELECT 1 FROM drive_sync_settings WHERE id = 1 AND root_dir IS NOT NULL
  );
