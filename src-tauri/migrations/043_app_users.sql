-- ============================================================
-- MIGRACIÓN 043: usuarios de la aplicación
-- ============================================================
-- Cada persona que usa la caja entra con su PIN. El rol decide qué puede
-- hacer (la tabla de permisos vive en Rust: modules/auth/permissions.rs).
--
--   * pin_hash: Argon2id en formato PHC. El PIN nunca se guarda en claro.
--   * failed_attempts / locked_until: bloqueo temporal tras varios PIN
--     incorrectos seguidos.
--   * No se borran usuarios: se desactivan, para que la auditoría siga
--     apuntando a alguien que existió.

CREATE TABLE app_users (
    id              SERIAL PRIMARY KEY,
    name            TEXT        NOT NULL
                    CHECK (length(btrim(name)) BETWEEN 1 AND 60),
    role            TEXT        NOT NULL
                    CHECK (role IN ('cashier', 'supervisor', 'admin')),
    pin_hash        TEXT        NOT NULL,
    is_active       BOOLEAN     NOT NULL DEFAULT TRUE,
    failed_attempts INTEGER     NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
    locked_until    TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- "Ana" y " ana " son la misma persona.
CREATE UNIQUE INDEX uq_app_users_name ON app_users (lower(btrim(name)));
