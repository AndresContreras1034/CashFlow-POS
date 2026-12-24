-- ============================================================
-- MIGRACIÓN 097: Cuándo se probó restaurar cada backup
-- ============================================================
-- La rotación nunca debe borrar la última copia que SÍ se probó restaurando:
-- si el backup más nuevo resulta malo, esa es la que queda. `verified_at` se
-- llena cuando una restauración de prueba (verify.rs) sale bien.

ALTER TABLE backup_history ADD COLUMN verified_at TIMESTAMPTZ;

-- Pruebas anteriores que ya salieron bien (la más reciente de cada backup).
UPDATE backup_history h
   SET verified_at = c.last_ok
  FROM (SELECT backup_id, MAX(checked_at) AS last_ok
          FROM backup_restore_checks WHERE ok AND backup_id IS NOT NULL
         GROUP BY backup_id) c
 WHERE h.id = c.backup_id;
