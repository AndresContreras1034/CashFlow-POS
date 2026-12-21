-- ============================================================
-- MIGRACIÓN 057: Restauraciones de prueba de los backups
-- ============================================================
-- Un backup que nunca se restauró no es una garantía. Cada semana la app
-- restaura el último backup en una base temporal, comprueba que se lee y la
-- borra. Aquí queda el resultado de cada prueba.

CREATE TABLE backup_restore_checks (
    id             SERIAL PRIMARY KEY,
    backup_id      INT REFERENCES backup_history(id) ON DELETE SET NULL,
    file_name      TEXT,
    checked_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ok             BOOLEAN NOT NULL,
    error_message  TEXT
);

CREATE INDEX idx_backup_restore_checks_at ON backup_restore_checks (checked_at DESC);
