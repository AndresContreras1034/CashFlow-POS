-- A5-06: huella del contenido de la venta junto con su clave de idempotencia.
-- Reutilizar la clave con otro carrito o importe se rechaza en lugar de
-- devolver la venta original. Las ventas anteriores quedan sin huella y se
-- siguen tratando como antes.
ALTER TABLE sales ADD COLUMN idempotency_fingerprint TEXT;
