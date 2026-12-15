-- Reversa del escenario «equipo» (andrea/brayan/camila/diego/erika .demo). Una transacción.
-- Con ella quedan dos usos:
--   * volver a probar: quita SOLO lo que importaron los 5 celulares del equipo y repone las
--     existencias de los productos demo (las existencias iniciales menos lo vendido por otros);
--   * desmontar: con -v desmontar=1 también borra celulares, ubicaciones, asignaciones y
--     trabajadores del equipo y desactiva las 30 tiendas (los clientes no se pueden borrar).
-- No toca camilo.demo ni sus ventas pendientes, ni clientes/productos reales.
-- Uso: psql -v desmontar=0 -f demo-equipo-reversa.sql   (o desmontar=1)
\if :{?desmontar}
\else
\set desmontar 0
\endif
BEGIN;
CREATE TEMP TABLE equipo_devices ON COMMIT DROP AS
  SELECT unnest(ARRAY['movil-andrea.demo','movil-brayan.demo','movil-camila.demo','movil-diego.demo','movil-erika.demo']) AS id;
CREATE TEMP TABLE equipo_sales ON COMMIT DROP AS
  SELECT sale_id AS id FROM imported_workday_sales WHERE device_id IN (SELECT id FROM equipo_devices);
DELETE FROM inventory_movements WHERE sale_id IN (SELECT id FROM equipo_sales);
DELETE FROM sale_payments       WHERE sale_id IN (SELECT id FROM equipo_sales);
DELETE FROM sale_items          WHERE sale_id IN (SELECT id FROM equipo_sales);
DELETE FROM imported_workday_sales WHERE device_id IN (SELECT id FROM equipo_devices);
DELETE FROM sales WHERE id IN (SELECT id FROM equipo_sales);
DELETE FROM workday_sale_dismissals WHERE device_id IN (SELECT id FROM equipo_devices);
DELETE FROM workday_visits          WHERE device_id IN (SELECT id FROM equipo_devices);
DELETE FROM workday_sales_imports   WHERE device_id IN (SELECT id FROM equipo_devices);
DELETE FROM drive_sync_files WHERE relative_path SIMILAR TO 'jornadas/(andrea|brayan|camila|diego|erika)\.demo/%';

-- Existencias iniciales del inventario demo menos lo que sigan vendiendo otras jornadas.
WITH inicial(barcode, stock) AS (VALUES
  ('7709900000013',60),('7709900000020',40),('7709900000037',30),('7709900000044',80),('7709900000051',12),
  ('7709900000068',25),('7709900000075',24),('7709900000082',30),('7709900000099',40),('7709900000105',20))
UPDATE product_variants v
   SET stock = i.stock - COALESCE((SELECT sum(si.quantity) FROM sale_items si JOIN sales s ON s.id = si.sale_id
                                    WHERE si.variant_id = v.id AND s.status = 'completed'), 0)
  FROM inicial i WHERE v.barcode = i.barcode;

\if :desmontar
DELETE FROM workday_customers WHERE device_id IN (SELECT id FROM equipo_devices);
DELETE FROM route_assignments WHERE customer_id BETWEEN 9101 AND 9130;
UPDATE customers SET is_active = FALSE WHERE id BETWEEN 9101 AND 9130;
DELETE FROM workday_devices WHERE device_id IN (SELECT id FROM equipo_devices);
DELETE FROM field_workers WHERE id IN ('andrea.demo','brayan.demo','camila.demo','diego.demo','erika.demo');
\endif
COMMIT;
