-- ============================================================
-- MIGRACIÓN 068: agenda semanal por trabajador y resultados de entrega
-- ============================================================
-- Aditiva: solo tablas nuevas; no toca ninguna tabla existente.
-- (065 nómina 2, 066 cajas y 067 informes de vendedor están reservadas.)

-- Plantilla semanal del vendedor: qué le toca cada día (1 = lunes … 7 = domingo).
-- Un cliente puede estar en varios días («dividir un cliente en días»), pero
-- una sola vez por día. Las entregas NO se guardan aquí: se derivan de las
-- rutas por día y de las ventas con día de entrega (061).
CREATE TABLE worker_agenda_items (
    id         UUID PRIMARY KEY,
    worker_id  TEXT NOT NULL REFERENCES field_workers (id) ON DELETE CASCADE,
    weekday    SMALLINT NOT NULL CHECK (weekday BETWEEN 1 AND 7),
    kind       TEXT NOT NULL CHECK (kind IN ('visit', 'task')),
    store_id   INT REFERENCES customers (id) ON DELETE RESTRICT,
    text       TEXT CHECK (text IS NULL OR (btrim(text) <> '' AND char_length(text) <= 300)),
    position   INT NOT NULL CHECK (position >= 1),
    active     BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT ck_agenda_item_shape CHECK (
        (kind = 'visit' AND store_id IS NOT NULL AND text IS NULL)
        OR (kind = 'task' AND text IS NOT NULL AND store_id IS NULL)
    )
);
CREATE INDEX idx_agenda_items_worker_day ON worker_agenda_items (worker_id, weekday, position);
CREATE UNIQUE INDEX uq_agenda_visit_per_day
    ON worker_agenda_items (worker_id, weekday, store_id) WHERE kind = 'visit';
CREATE INDEX idx_agenda_items_store ON worker_agenda_items (store_id) WHERE store_id IS NOT NULL;

-- Un entregador que usa celular se vincula a un trabajador (su identidad en el
-- celular); su agenda publicada lleva las entregas de sus rutas.
CREATE TABLE agenda_driver_links (
    driver_id INT PRIMARY KEY REFERENCES delivery_drivers (id) ON DELETE CASCADE,
    worker_id TEXT NOT NULL UNIQUE REFERENCES field_workers (id) ON DELETE CASCADE,
    linked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Resultado de una entrega, enviado desde el celular dentro de la jornada
-- (`deliveryResults`). Solo se registra: no cambia importes ni stock.
CREATE TABLE delivery_results (
    id          UUID PRIMARY KEY,
    device_id   TEXT NOT NULL,
    export_id   TEXT NOT NULL,
    worker_id   TEXT NOT NULL,
    worker_name TEXT NOT NULL,
    sale_id     INT NOT NULL REFERENCES sales (id) ON DELETE RESTRICT,
    status      TEXT NOT NULL CHECK (status IN ('delivered', 'not_delivered')),
    reason      TEXT CHECK (reason IS NULL OR reason IN ('closed', 'absent', 'rejected', 'no_stock', 'other')),
    note        TEXT CHECK (note IS NULL OR char_length(note) <= 500),
    at          TIMESTAMPTZ NOT NULL,
    collected   BIGINT CHECK (collected IS NULL OR collected >= 0),
    received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_delivery_results_sale ON delivery_results (sale_id, at DESC);
