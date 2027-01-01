-- Venta que se cobra al entregar: es un fiado que además aparece «por cobrar» en la entrega.
ALTER TABLE fiados ADD COLUMN on_delivery BOOLEAN NOT NULL DEFAULT FALSE;
