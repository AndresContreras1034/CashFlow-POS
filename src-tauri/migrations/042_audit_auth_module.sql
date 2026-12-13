-- Va sola a proposito (igual que 013, 023, 025 y 029): PostgreSQL no permite
-- usar un valor de enum recien anadido dentro de la misma transaccion.
ALTER TYPE audit_module ADD VALUE IF NOT EXISTS 'auth';
