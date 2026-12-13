-- ============================================================
-- MIGRACIÓN 042: módulo de auditoría para usuarios y sesiones
-- ============================================================
-- Va sola a propósito (igual que 013, 023, 025 y 029): PostgreSQL no permite
-- usar un valor de enum recién añadido dentro de la misma transacción.
ALTER TYPE audit_module ADD VALUE IF NOT EXISTS 'auth';
