-- Ubicación manual del cliente (para el mapa y para la ruta que se envía al celular).
-- Tiene prioridad sobre la ubicación que reporta el celular en una jornada.
ALTER TABLE customers
    ADD COLUMN latitude  DOUBLE PRECISION,
    ADD COLUMN longitude DOUBLE PRECISION,
    ADD CONSTRAINT ck_customers_location_pair
        CHECK ((latitude IS NULL) = (longitude IS NULL)),
    ADD CONSTRAINT ck_customers_location_range
        CHECK (latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180);
