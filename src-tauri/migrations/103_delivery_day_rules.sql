-- Regla «lo que se vende tal día se entrega tal día» (1 = lunes … 7 = domingo). Sin fila = el siguiente día de ruta.
CREATE TABLE delivery_day_rules (
    sale_weekday     SMALLINT PRIMARY KEY CHECK (sale_weekday BETWEEN 1 AND 7),
    delivery_weekday SMALLINT NOT NULL CHECK (delivery_weekday BETWEEN 1 AND 7)
);
