-- Reversa de la demo de la semana (camilo.demo). Una transacción. Solo toca lo
-- que importó la demo: dispositivo movil-camilo.demo y códigos 77099000...
-- Los eventos de auditoría son de solo anexar y se conservan. Los clientes no
-- se pueden borrar (regla del sistema): 9001-9004 quedan inactivos y sin ruta.
BEGIN;
CREATE TEMP TABLE demo_sales ON COMMIT DROP AS
  SELECT sale_id AS id FROM imported_workday_sales WHERE device_id = 'movil-camilo.demo';
DELETE FROM inventory_movements WHERE sale_id IN (SELECT id FROM demo_sales);
DELETE FROM sale_payments       WHERE sale_id IN (SELECT id FROM demo_sales);
DELETE FROM sale_items          WHERE sale_id IN (SELECT id FROM demo_sales);
DELETE FROM imported_workday_sales WHERE device_id = 'movil-camilo.demo';
DELETE FROM sales WHERE id IN (SELECT id FROM demo_sales);
DELETE FROM workday_sale_dismissals WHERE device_id = 'movil-camilo.demo';
DELETE FROM workday_visits          WHERE device_id = 'movil-camilo.demo';
DELETE FROM workday_sales_imports   WHERE device_id = 'movil-camilo.demo';
DELETE FROM workday_customers       WHERE device_id = 'movil-camilo.demo';
DELETE FROM route_assignments WHERE customer_id BETWEEN 9001 AND 9004;
UPDATE customers SET is_active = FALSE WHERE id BETWEEN 9001 AND 9004;
DELETE FROM workday_devices WHERE device_id = 'movil-camilo.demo';
-- Productos demo: ya sin ventas ni movimientos, se borran (variantes en cascada).
DELETE FROM inventory_movements WHERE variant_id IN (SELECT id FROM product_variants WHERE barcode LIKE '77099000%');
DELETE FROM products WHERE id IN (SELECT product_id FROM product_variants WHERE barcode LIKE '77099000%');
COMMIT;
