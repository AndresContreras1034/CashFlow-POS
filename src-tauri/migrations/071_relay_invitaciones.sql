-- ============================================================
-- MIGRACIÓN 071: invitaciones del relé (contrato 1.2)
-- ============================================================
-- Aditiva. Un «código de vinculación» deja al celular activo y atado a su trabajador
-- sin que el PC esté encendido ni pulse «Aceptar». Aquí solo se guarda lo necesario
-- para avisar y auditar; el CÓDIGO nunca se guarda (se muestra una vez).

-- Espejo local de las invitaciones creadas desde este PC (para avisar cuando están por caducar).
CREATE TABLE relay_invitations (
    id          TEXT PRIMARY KEY,
    worker_id   TEXT NOT NULL,
    worker_name TEXT NOT NULL,
    expires_at  BIGINT NOT NULL,
    max_uses    INTEGER NOT NULL CHECK (max_uses BETWEEN 1 AND 5),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    revoked_at  TIMESTAMPTZ
);

-- Celulares que entraron por invitación y ya se reconocieron en este PC.
CREATE TABLE relay_invited_devices (
    device_id        TEXT PRIMARY KEY,
    worker_id        TEXT NOT NULL,
    name             TEXT NOT NULL,
    invitation_id    TEXT,
    joined_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    notice_dismissed BOOLEAN NOT NULL DEFAULT FALSE
);
