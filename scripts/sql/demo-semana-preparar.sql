-- Prepara la demo de la semana (camilo.demo): productos de dulcería, tiendas de
-- ruta 9001-9004 CON ubicación y su asignación. Una sola transacción e
-- idempotente. Luego se importan las jornadas con el binario seed_demo_week.
-- No toca nada que no sea demo: códigos 77099000..., clientes 9001-9004.
BEGIN;

-- Inventario demo al 2026-12-07 (código, nombre, existencias, precio).
CREATE TEMP TABLE demo_products (barcode text, name text, stock int, price bigint) ON COMMIT DROP;
INSERT INTO demo_products VALUES
 ('7709900000013','Bon Bon Bum fresa unidad',60,40000),
 ('7709900000020','Chocolatina Jet 12 g',40,65000),
 ('7709900000037','Gomas Trululú 80 g',30,220000),
 ('7709900000044','Colombina Coffee Delight unidad',80,25000),
 ('7709900000051','Arequipe 250 g',12,550000),
 ('7709900000068','Cocada unidad',25,130000),
 ('7709900000075','Bocadillo veleño 100 g',24,220000),
 ('7709900000082','Maní confitado 50 g',30,150000),
 ('7709900000099','Supercoco unidad',40,110000),
 ('7709900000105','Jumbo Jet 30 g',20,170000);

-- Producto + variante solo si el código aún no existe.
DO $$
DECLARE r record; pid int;
        cat_id int := (SELECT id FROM categories WHERE name = 'Dulces y chocolates');
BEGIN
  IF cat_id IS NULL THEN RAISE EXCEPTION 'Falta la categoría Dulces y chocolates'; END IF;
  FOR r IN SELECT * FROM demo_products LOOP
    IF NOT EXISTS (SELECT 1 FROM product_variants WHERE barcode = r.barcode) THEN
      INSERT INTO products (category_id, name, brand) VALUES (cat_id, r.name, 'Demo') RETURNING id INTO pid;
      INSERT INTO product_variants (product_id, attributes, sku, barcode, price, cost, stock, stock_min)
      VALUES (pid, '{}'::jsonb, 'DEMO-' || right(r.barcode, 4), r.barcode, r.price, (r.price * 0.7)::bigint, r.stock, 0);
    END IF;
  END LOOP;
END $$;

-- Tiendas de barrio con dirección completa (Bogotá).
INSERT INTO customers (id, name, phone, address, notes, created_by) VALUES
 (9001,'Tienda La Esperanza','3105550101','Calle 12 # 5-30, barrio La Candelaria, Bogotá','Tienda demo de ruta','demo'),
 (9002,'Miscelánea El Vecino','3105550102','Carrera 7 # 22-15, barrio La Macarena, Bogotá','Tienda demo de ruta','demo'),
 (9003,'Minimercado San José','3105550103','Calle 45 # 13-40, barrio Palermo, Bogotá','Tienda demo de ruta','demo'),
 (9004,'Supertienda Doña Rosa','3105550104','Carrera 30 # 8-72, barrio Ciudad Montes, Bogotá','Tienda demo de ruta','demo')
ON CONFLICT (id) DO NOTHING;

-- Ubicación: el servidor solo conoce coordenadas por workday_customers
-- (la clave TDA:<id> es la que usa la ruta enviada al celular).
INSERT INTO workday_customers (device_id, customer_key, customer_id, latitude, longitude) VALUES
 ('movil-camilo.demo','TDA:9001',9001,4.6021,-74.0702),
 ('movil-camilo.demo','TDA:9002',9002,4.6153,-74.0688),
 ('movil-camilo.demo','TDA:9003',9003,4.6377,-74.0651),
 ('movil-camilo.demo','TDA:9004',9004,4.6089,-74.0856)
ON CONFLICT (device_id, customer_key) DO NOTHING;

INSERT INTO route_assignments (customer_id, worker_id) VALUES
 (9001,'camilo.demo'),(9002,'camilo.demo'),(9003,'camilo.demo'),(9004,'camilo.demo')
ON CONFLICT (customer_id) DO NOTHING;

COMMIT;
