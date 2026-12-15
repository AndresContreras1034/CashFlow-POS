-- Demo equipo: deja SOLO los 10 productos de dulceria demo activos y desvincula los 5 celulares de prueba.
-- Idempotente. No borra nada: desactiva productos (igual que la app: products.is_active=false; las variantes no se tocan)
-- y guarda los ids en demo_desactivados para la reversa. No toca ventas, clientes ni movil-camilo.demo.
BEGIN;
CREATE TABLE IF NOT EXISTS demo_desactivados (
  product_id INT PRIMARY KEY,
  name TEXT NOT NULL,
  desactivado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO demo_desactivados (product_id, name)
SELECT id, name FROM products WHERE is_active AND brand IS DISTINCT FROM 'Demo'
ON CONFLICT (product_id) DO NOTHING;
UPDATE products SET is_active = FALSE
 WHERE is_active AND id IN (SELECT product_id FROM demo_desactivados);
DELETE FROM workday_devices
 WHERE device_id IN ('movil-andrea.demo','movil-brayan.demo','movil-camila.demo','movil-diego.demo','movil-erika.demo');
COMMIT;
