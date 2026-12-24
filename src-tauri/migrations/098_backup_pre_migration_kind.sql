-- ============================================================
-- MIGRACIÓN 098: el respaldo previo a migrar queda en el historial
-- ============================================================
-- Hasta ahora el respaldo de seguridad que se hace antes de migrar vivía solo como archivo suelto. Ahora se
-- registra en backup_history (kind 'pre_migration') justo después de migrar, y se copia a la segunda carpeta.

ALTER TABLE backup_history DROP CONSTRAINT ck_backup_history_kind;
ALTER TABLE backup_history ADD CONSTRAINT ck_backup_history_kind
    CHECK (kind IN ('manual', 'scheduled', 'catchup', 'pre_restore', 'pre_import', 'pre_migration'));
