-- ============================================================
-- MIGRACIÓN 061: entregadores, rutas de entrega por día y día de entrega en ventas
-- ============================================================
-- Aditiva: tablas nuevas y dos columnas NULL en `sales` (sin valor por
-- defecto, así PostgreSQL no reescribe la tabla ni cambia ninguna venta
-- existente). Las ventas viejas quedan sin día ni ruta de entrega.
-- (062 compras, 063 devoluciones y 064 nómina están reservadas.)

-- Quien lleva los pedidos. Distinto de `field_workers` (vendedores de ruta que
-- usan el celular y se sincronizan por Drive): un entregador no tiene celular
-- de ventas ni inventario por vendedor.
CREATE TABLE delivery_drivers (
    id         SERIAL PRIMARY KEY,
    name       VARCHAR(120) NOT NULL CHECK (btrim(name) <> ''),
    phone      VARCHAR(40),
    vehicle    VARCHAR(80),
    notes      TEXT,
    is_active  BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX uq_delivery_drivers_name ON delivery_drivers (lower(btrim(name)));

-- Plantilla semanal: cada ruta es de un día (1 = lunes … 7 = domingo).
CREATE TABLE delivery_routes (
    id         SERIAL PRIMARY KEY,
    weekday    SMALLINT NOT NULL CHECK (weekday BETWEEN 1 AND 7),
    name       VARCHAR(120) NOT NULL CHECK (btrim(name) <> ''),
    driver_id  INT REFERENCES delivery_drivers (id) ON DELETE RESTRICT,
    is_active  BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX uq_delivery_routes_day_name ON delivery_routes (weekday, lower(btrim(name)));
CREATE INDEX idx_delivery_routes_driver ON delivery_routes (driver_id) WHERE driver_id IS NOT NULL;

-- Tiendas de cada ruta, en el orden de visita.
CREATE TABLE delivery_route_stops (
    route_id    INT NOT NULL REFERENCES delivery_routes (id) ON DELETE CASCADE,
    customer_id INT NOT NULL REFERENCES customers (id) ON DELETE RESTRICT,
    position    INT NOT NULL CHECK (position >= 1),
    PRIMARY KEY (route_id, customer_id)
);
CREATE INDEX idx_delivery_stops_customer ON delivery_route_stops (customer_id);

-- Día de entrega y ruta de cada venta (opcionales).
ALTER TABLE sales
    ADD COLUMN delivery_date     DATE,
    ADD COLUMN delivery_route_id INT;

-- NOT VALID: no revisa filas históricas (todas NULL); las nuevas sí cumplen.
ALTER TABLE sales
    ADD CONSTRAINT fk_sales_delivery_route
    FOREIGN KEY (delivery_route_id) REFERENCES delivery_routes (id) ON DELETE RESTRICT
    NOT VALID;

CREATE INDEX idx_sales_delivery_date ON sales (delivery_date) WHERE delivery_date IS NOT NULL;
CREATE INDEX idx_sales_delivery_route ON sales (delivery_route_id) WHERE delivery_route_id IS NOT NULL;
