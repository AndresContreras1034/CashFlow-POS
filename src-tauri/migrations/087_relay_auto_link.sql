-- ============================================================
-- MIGRACIÓN 087: vinculación automática del celular por el relé
-- ============================================================
-- Aditiva. El PC crea solo una invitación por trabajador y la publica en su agenda
-- (`relay.link_code`) mientras no tenga celular vinculado. A diferencia de las invitaciones
-- manuales (código que se muestra una vez), este código DEBE conservarse hasta que el celular lo
-- canjee o caduque: la agenda se republica y no puede cambiar de código en cada publicación.
-- Nunca se escribe en registros ni en la auditoría. Se borra al caducar o al vincularse el celular.
CREATE TABLE IF NOT EXISTS relay_auto_links (
    worker_id     TEXT PRIMARY KEY,
    invitation_id TEXT,
    link_code     TEXT NOT NULL,
    expires_at    BIGINT NOT NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
