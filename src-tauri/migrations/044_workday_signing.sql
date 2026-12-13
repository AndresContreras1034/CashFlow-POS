-- ============================================================
-- MIGRACIÓN 044: Firma de jornadas, celulares vinculados e inventario enviado
-- ============================================================
-- Cada celular firma su jornada con una clave Ed25519 que no sale del
-- equipo. El PC guarda la clave pública la primera vez que una persona con
-- sesión vincula el celular; a partir de ahí, un archivo alterado o firmado
-- con otra clave se rechaza.

CREATE TABLE workday_devices (
    device_id     TEXT PRIMARY KEY,
    -- Clave pública Ed25519 en hexadecimal (32 bytes = 64 caracteres).
    public_key    TEXT NOT NULL CHECK (public_key ~ '^[0-9a-f]{64}$'),
    fingerprint   TEXT NOT NULL,
    label         VARCHAR(100),
    paired_by     VARCHAR(50) NOT NULL,
    paired_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    revoked_by    VARCHAR(50),
    revoked_at    TIMESTAMPTZ,
    CONSTRAINT ck_workday_devices_revoked
        CHECK ((revoked_at IS NULL) = (revoked_by IS NULL))
);

-- Política del equipo. Una sola fila. Mientras la app del celular no firme,
-- se aceptan jornadas sin firma (marcadas como tales); al activar la
-- exigencia, solo entran las firmadas por un celular vinculado.
CREATE TABLE workday_sync_policy (
    id                 SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    require_signature  BOOLEAN NOT NULL DEFAULT FALSE,
    updated_by         VARCHAR(50),
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO workday_sync_policy (id) VALUES (1);

-- Cada inventario distinto que se envía a los celulares. El celular devuelve
-- `catalog_snapshot_id` en su jornada y el PC compara los precios vendidos
-- contra exactamente esa lista.
CREATE TABLE inventory_snapshots (
    id               UUID PRIMARY KEY,
    products_sha256  TEXT NOT NULL UNIQUE,
    -- { "<barcode>": <precio en unidades mínimas>, ... }
    prices           JSONB NOT NULL,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE workday_sales_imports
    ADD COLUMN signature_status TEXT NOT NULL DEFAULT 'unsigned'
        CHECK (signature_status IN ('unsigned', 'signed')),
    ADD COLUMN device_fingerprint TEXT;
