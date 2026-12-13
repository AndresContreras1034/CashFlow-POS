-- ============================================================
-- MIGRACIÓN 043: Usuarios de la aplicación de escritorio
-- ============================================================
-- Sin roles: en esta versión el PC supervisa y todos los usuarios tienen el
-- mismo acceso. Lo que se exige es identidad: cada acción queda a nombre de
-- quien inició sesión, no de un nombre escrito en la pantalla.
--
-- No hay usuario por defecto. La primera vez que se abre la aplicación se
-- crea el administrador desde la pantalla de configuración inicial.

CREATE TABLE app_users (
    id             SERIAL PRIMARY KEY,
    username       VARCHAR(50)  NOT NULL,
    display_name   VARCHAR(100) NOT NULL,
    -- Cadena PHC de Argon2id (incluye algoritmo, parámetros y sal).
    password_hash  TEXT         NOT NULL,
    is_active      BOOLEAN      NOT NULL DEFAULT TRUE,
    created_by     VARCHAR(50),
    created_at     TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at     TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    last_login_at  TIMESTAMPTZ,

    CONSTRAINT ck_app_users_username
        CHECK (username ~ '^[a-z0-9._-]{3,50}$'),
    CONSTRAINT ck_app_users_display_name
        CHECK (length(btrim(display_name)) BETWEEN 1 AND 100),
    CONSTRAINT ck_app_users_password_hash
        CHECK (password_hash LIKE '$argon2id$%')
);

CREATE UNIQUE INDEX uq_app_users_username ON app_users (username);
