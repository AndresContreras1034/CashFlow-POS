BEGIN;

DELETE FROM categories;
ALTER SEQUENCE categories_id_seq RESTART WITH 1;

INSERT INTO categories (name, description) VALUES
  ('Dulces', 'Chocolates, caramelos y golosinas'),
  ('Ponqués y galletas', 'Productos empacados de panadería y galletería'),
  ('Snacks', 'Pasabocas empacados'),
  ('Bebidas', 'Bebidas sin alcohol'),
  ('Cervezas', 'Cervezas nacionales');

INSERT INTO suppliers (name, city, payment_terms_days, lead_time_days, priority, notes, created_by) VALUES
  ('Bavaria', 'Bogotá', 30, 2, 'preferred', 'Fabricante colombiano; condiciones comerciales simuladas para el entorno local.', 'Carga local'),
  ('Colombina', 'La Paila, Valle del Cauca', 30, 3, 'preferred', 'Fabricante colombiano; condiciones comerciales simuladas para el entorno local.', 'Carga local'),
  ('Ramo', 'Bogotá', 21, 2, 'preferred', 'Fabricante colombiano; condiciones comerciales simuladas para el entorno local.', 'Carga local'),
  ('Postobón', 'Medellín', 21, 2, 'preferred', 'Fabricante colombiano; condiciones comerciales simuladas para el entorno local.', 'Carga local'),
  ('Compañía Nacional de Chocolates', 'Medellín', 30, 3, 'normal', 'Fabricante colombiano; condiciones comerciales simuladas para el entorno local.', 'Carga local'),
  ('Aldor', 'Cali', 21, 3, 'normal', 'Fabricante colombiano; condiciones comerciales simuladas para el entorno local.', 'Carga local'),
  ('Compañía de Galletas Noel', 'Medellín', 30, 3, 'normal', 'Fabricante colombiano; condiciones comerciales simuladas para el entorno local.', 'Carga local'),
  ('Super de Alimentos', 'Manizales', 21, 3, 'normal', 'Fabricante colombiano; condiciones comerciales simuladas para el entorno local.', 'Carga local');

CREATE TEMP TABLE seed_items (
  product_name TEXT NOT NULL,
  brand TEXT NOT NULL,
  category_name TEXT NOT NULL,
  description TEXT NOT NULL,
  supplier_name TEXT NOT NULL,
  presentation TEXT NOT NULL,
  flavor TEXT NOT NULL,
  sku TEXT PRIMARY KEY,
  price_cop BIGINT NOT NULL,
  cost_cop BIGINT NOT NULL,
  opening_stock INT NOT NULL,
  stock_min INT NOT NULL,
  lot_code TEXT NOT NULL,
  received_on DATE NOT NULL,
  expires_on DATE NOT NULL
) ON COMMIT DROP;

INSERT INTO seed_items VALUES
  ('Bon Bon Bum', 'Colombina', 'Dulces', 'Chupeta con centro masticable.', 'Colombina', 'Unidad 17 g', 'Fresa', 'COL-BBB-FRE-017', 1800, 1050, 110, 18, 'LT-COL-BBB-FRE-2610', '2026-10-01', '2027-10-01'),
  ('Bon Bon Bum', 'Colombina', 'Dulces', 'Chupeta con centro masticable.', 'Colombina', 'Unidad 17 g', 'Mango', 'COL-BBB-MAN-017', 1800, 1050, 105, 18, 'LT-COL-BBB-MAN-2610', '2026-10-01', '2027-10-01'),
  ('Chocoramo', 'Ramo', 'Ponqués y galletas', 'Ponqué cubierto de chocolate.', 'Ramo', 'Tajada 65 g', 'Original', 'RAM-CHO-ORI-065', 3200, 2250, 84, 12, 'LT-RAM-CHO-ORI-2610', '2026-10-01', '2027-01-30'),
  ('Chocoramo', 'Ramo', 'Ponqués y galletas', 'Ponqué cubierto de chocolate.', 'Ramo', 'Paquete x 6', 'Mini', 'RAM-CHO-MIN-006', 12500, 8900, 62, 8, 'LT-RAM-CHO-MIN-2610', '2026-10-01', '2027-01-30'),
  ('Chocolatina Jet', 'Jet', 'Dulces', 'Chocolatina de consumo individual y para compartir.', 'Compañía Nacional de Chocolates', 'Unidad 12 g', 'Chocolate de leche', 'JET-LEC-012', 1500, 920, 120, 20, 'LT-JET-LEC-2610', '2026-10-01', '2027-08-01'),
  ('Chocolatina Jet', 'Jet', 'Dulces', 'Chocolatina de consumo individual y para compartir.', 'Compañía Nacional de Chocolates', 'Caja x 12', 'Chocolate de leche', 'JET-LEC-012X12', 16800, 10800, 62, 8, 'LT-JET-CAJ-2610', '2026-10-01', '2027-08-01'),
  ('Supercoco', 'Colombina', 'Dulces', 'Dulce de coco tradicional colombiano.', 'Colombina', 'Unidad 20 g', 'Tradicional', 'COL-SCO-TRA-020', 1200, 700, 120, 20, 'LT-COL-SCO-TRA-2610', '2026-10-01', '2027-08-01'),
  ('Supercoco', 'Colombina', 'Dulces', 'Dulce de coco tradicional colombiano.', 'Colombina', 'Bolsa x 12', 'Mini', 'COL-SCO-MIN-012', 11800, 7900, 66, 8, 'LT-COL-SCO-MIN-2610', '2026-10-01', '2027-08-01'),
  ('Nucita', 'Colombina', 'Dulces', 'Crema dulce de chocolate para consumo individual.', 'Colombina', 'Vasito 14 g', 'Chocolate y vainilla', 'COL-NUC-VAS-014', 1700, 980, 100, 16, 'LT-COL-NUC-VAS-2610', '2026-10-01', '2027-08-01'),
  ('Nucita', 'Colombina', 'Dulces', 'Crema dulce de chocolate para consumo individual.', 'Colombina', 'Bandeja x 12', 'Chocolate y vainilla', 'COL-NUC-VAS-12U', 18600, 11800, 58, 8, 'LT-COL-NUC-BAN-2610', '2026-10-01', '2027-08-01'),
  ('Barrilete', 'Super de Alimentos', 'Dulces', 'Dulce masticable de colores.', 'Super de Alimentos', 'Unidad 12 g', 'Frutas', 'SUP-BAR-FRU-012', 1000, 560, 120, 22, 'LT-SUP-BAR-FRU-2610', '2026-10-01', '2027-08-01'),
  ('Barrilete', 'Super de Alimentos', 'Dulces', 'Dulce masticable de colores.', 'Super de Alimentos', 'Bolsa x 24', 'Surtido', 'SUP-BAR-SUR-024', 19800, 13200, 58, 8, 'LT-SUP-BAR-SUR-2610', '2026-10-01', '2027-08-01'),
  ('Gomitas Trululu', 'Aldor', 'Dulces', 'Gomitas surtidas para compartir.', 'Aldor', 'Bolsa 80 g', 'Ositos', 'ALD-TRU-OSI-080', 4200, 2700, 84, 12, 'LT-ALD-TRU-OSI-2610', '2026-10-01', '2027-08-01'),
  ('Gomitas Trululu', 'Aldor', 'Dulces', 'Gomitas surtidas para compartir.', 'Aldor', 'Bolsa 80 g', 'Gusanitos', 'ALD-TRU-GUS-080', 4200, 2700, 82, 12, 'LT-ALD-TRU-GUS-2610', '2026-10-01', '2027-08-01'),
  ('Chocmelos', 'Colombina', 'Dulces', 'Malvaviscos cubiertos de chocolate.', 'Colombina', 'Bolsa 50 g', 'Original', 'COL-CHM-IND-050', 3900, 2500, 82, 12, 'LT-COL-CHM-IND-2610', '2026-10-01', '2027-06-01'),
  ('Chocmelos', 'Colombina', 'Dulces', 'Malvaviscos cubiertos de chocolate.', 'Colombina', 'Bolsa 150 g', 'Familiar', 'COL-CHM-FAM-150', 8900, 6100, 65, 10, 'LT-COL-CHM-FAM-2610', '2026-10-01', '2027-06-01'),
  ('Coffee Delight', 'Colombina', 'Dulces', 'Caramelo con sabor a café.', 'Colombina', 'Unidad', 'Café', 'COL-CFD-UNI-001', 800, 430, 120, 24, 'LT-COL-CFD-UNI-2610', '2026-10-01', '2027-10-01'),
  ('Coffee Delight', 'Colombina', 'Dulces', 'Caramelo con sabor a café.', 'Colombina', 'Bolsa x 24', 'Café', 'COL-CFD-BOL-024', 15400, 10200, 60, 8, 'LT-COL-CFD-BOL-2610', '2026-10-01', '2027-10-01'),
  ('Gansito', 'Ramo', 'Ponqués y galletas', 'Ponqué relleno y cubierto de chocolate.', 'Ramo', 'Unidad 50 g', 'Original', 'RAM-GAN-ORI-050', 3000, 2050, 86, 14, 'LT-RAM-GAN-ORI-2610', '2026-10-01', '2027-01-30'),
  ('Gansito', 'Ramo', 'Ponqués y galletas', 'Ponqué relleno y cubierto de chocolate.', 'Ramo', 'Paquete x 6', 'Original', 'RAM-GAN-ORI-006', 16900, 11900, 58, 8, 'LT-RAM-GAN-MUL-2610', '2026-10-01', '2027-01-30'),
  ('Galletas Festival', 'Noel', 'Ponqués y galletas', 'Galletas rellenas para lonchera y consumo familiar.', 'Compañía de Galletas Noel', 'Paquete 403 g', 'Chocolate', 'NOE-FES-CHO-403', 8900, 6200, 68, 10, 'LT-NOE-FES-CHO-2610', '2026-10-01', '2027-08-01'),
  ('Galletas Festival', 'Noel', 'Ponqués y galletas', 'Galletas rellenas para lonchera y consumo familiar.', 'Compañía de Galletas Noel', 'Paquete 403 g', 'Vainilla', 'NOE-FES-VAI-403', 8900, 6200, 66, 10, 'LT-NOE-FES-VAI-2610', '2026-10-01', '2027-08-01'),
  ('Ponqué Gala', 'Ramo', 'Ponqués y galletas', 'Ponqué individual empacado.', 'Ramo', 'Unidad 35 g', 'Vainilla', 'RAM-GAL-VAI-035', 1800, 1150, 92, 14, 'LT-RAM-GAL-VAI-2610', '2026-10-01', '2027-01-30'),
  ('Ponqué Gala', 'Ramo', 'Ponqués y galletas', 'Ponqué individual empacado.', 'Ramo', 'Unidad 35 g', 'Chocolate', 'RAM-GAL-CHO-035', 1800, 1150, 90, 14, 'LT-RAM-GAL-CHO-2610', '2026-10-01', '2027-01-30'),
  ('Tostacos', 'Ramo', 'Snacks', 'Snack de maíz tostado.', 'Ramo', 'Bolsa 35 g', 'Limón', 'RAM-TOS-LIM-035', 2000, 1250, 85, 12, 'LT-RAM-TOS-LIM-2610', '2026-10-01', '2027-06-01'),
  ('Tostacos', 'Ramo', 'Snacks', 'Snack de maíz tostado.', 'Ramo', 'Bolsa 120 g', 'Natural familiar', 'RAM-TOS-NAT-120', 5900, 4100, 65, 10, 'LT-RAM-TOS-NAT-2610', '2026-10-01', '2027-06-01'),
  ('Maizitos', 'Ramo', 'Snacks', 'Pasabocas de maíz para compartir.', 'Ramo', 'Bolsa 40 g', 'Queso', 'RAM-MAI-QSO-040', 2200, 1390, 80, 12, 'LT-RAM-MAI-QSO-2610', '2026-10-01', '2027-06-01'),
  ('Maizitos', 'Ramo', 'Snacks', 'Pasabocas de maíz para compartir.', 'Ramo', 'Bolsa 40 g', 'BBQ', 'RAM-MAI-BBQ-040', 2200, 1390, 80, 12, 'LT-RAM-MAI-BBQ-2610', '2026-10-01', '2027-06-01'),
  ('Pony Malta', 'Bavaria', 'Bebidas', 'Bebida de malta sin alcohol.', 'Bavaria', 'Lata 330 ml', 'Original', 'BAV-PON-LAT-330', 2800, 1800, 92, 14, 'LT-BAV-PON-LAT-2610', '2026-10-01', '2027-08-01'),
  ('Pony Malta', 'Bavaria', 'Bebidas', 'Bebida de malta sin alcohol.', 'Bavaria', 'Botella 1 L', 'Original', 'BAV-PON-BOT-1L', 5200, 3500, 70, 10, 'LT-BAV-PON-BOT-2610', '2026-10-01', '2027-08-01'),
  ('Hit', 'Postobón', 'Bebidas', 'Bebida de fruta en empaque individual.', 'Postobón', 'Caja 237 ml', 'Mango', 'POS-HIT-MAN-237', 2200, 1400, 94, 14, 'LT-POS-HIT-MAN-2610', '2026-10-01', '2027-07-01'),
  ('Hit', 'Postobón', 'Bebidas', 'Bebida de fruta en empaque individual.', 'Postobón', 'Caja 237 ml', 'Mora', 'POS-HIT-MOR-237', 2200, 1400, 90, 14, 'LT-POS-HIT-MOR-2610', '2026-10-01', '2027-07-01'),
  ('Cerveza Águila', 'Águila', 'Cervezas', 'Cerveza lager nacional.', 'Bavaria', 'Botella retornable 330 ml', 'Original', 'BAV-AGU-BOT-330', 3200, 2050, 100, 16, 'LT-BAV-AGU-BOT-2610', '2026-10-01', '2027-05-01'),
  ('Cerveza Águila', 'Águila', 'Cervezas', 'Cerveza lager nacional.', 'Bavaria', 'Six pack lata 330 ml', 'Original', 'BAV-AGU-SIX-330', 18900, 13200, 68, 10, 'LT-BAV-AGU-SIX-2610', '2026-10-01', '2027-05-01'),
  ('Cerveza Póker', 'Póker', 'Cervezas', 'Cerveza lager nacional.', 'Bavaria', 'Botella retornable 330 ml', 'Original', 'BAV-POK-BOT-330', 3000, 1950, 100, 16, 'LT-BAV-POK-BOT-2610', '2026-10-01', '2027-05-01'),
  ('Cerveza Póker', 'Póker', 'Cervezas', 'Cerveza lager nacional.', 'Bavaria', 'Six pack lata 330 ml', 'Original', 'BAV-POK-SIX-330', 17900, 12400, 68, 10, 'LT-BAV-POK-SIX-2610', '2026-10-01', '2027-05-01'),
  ('Club Colombia', 'Club Colombia', 'Cervezas', 'Cerveza premium nacional.', 'Bavaria', 'Botella 330 ml', 'Dorada', 'BAV-CLC-DOR-330', 4300, 2900, 82, 12, 'LT-BAV-CLC-DOR-2610', '2026-10-01', '2027-05-01'),
  ('Club Colombia', 'Club Colombia', 'Cervezas', 'Cerveza premium nacional.', 'Bavaria', 'Botella 330 ml', 'Roja', 'BAV-CLC-ROJ-330', 4300, 2900, 80, 12, 'LT-BAV-CLC-ROJ-2610', '2026-10-01', '2027-05-01'),
  ('Cerveza Pilsen', 'Pilsen', 'Cervezas', 'Cerveza lager nacional.', 'Bavaria', 'Botella retornable 330 ml', 'Original', 'BAV-PIL-BOT-330', 3000, 1950, 88, 14, 'LT-BAV-PIL-BOT-2610', '2026-10-01', '2027-05-01'),
  ('Cerveza Pilsen', 'Pilsen', 'Cervezas', 'Cerveza lager nacional.', 'Bavaria', 'Botella 750 ml', 'Original', 'BAV-PIL-BOT-750', 5900, 4100, 66, 10, 'LT-BAV-PIL-750-2610', '2026-10-01', '2027-05-01');

INSERT INTO products (category_id, name, description, brand)
SELECT DISTINCT c.id, s.product_name, s.description, s.brand
FROM seed_items s
JOIN categories c ON c.name = s.category_name;

CREATE TEMP TABLE seed_product_ids ON COMMIT DROP AS
SELECT DISTINCT s.product_name, p.id AS product_id
FROM seed_items s
JOIN products p ON p.name = s.product_name;

INSERT INTO product_variants (product_id, attributes, sku, price, cost, stock, stock_min)
SELECT
  p.product_id,
  jsonb_build_object(
    'presentacion', s.presentation,
    'variedad', s.flavor,
    'lote', s.lot_code,
    'vencimiento', to_char(s.expires_on, 'YYYY-MM-DD')
  ),
  s.sku,
  s.price_cop * 100,
  s.cost_cop * 100,
  s.opening_stock,
  s.stock_min
FROM seed_items s
JOIN seed_product_ids p USING (product_name);

CREATE TEMP TABLE seed_variants ON COMMIT DROP AS
SELECT
  row_number() OVER (ORDER BY v.sku)::INT AS ordinal,
  v.id AS variant_id,
  v.sku,
  v.price,
  v.cost,
  s.opening_stock,
  s.stock_min,
  s.lot_code,
  s.received_on,
  s.expires_on,
  s.supplier_name,
  p.product_id,
  s.category_name
FROM seed_items s
JOIN product_variants v ON v.sku = s.sku
JOIN seed_product_ids p USING (product_name);

INSERT INTO supplier_categories (supplier_id, category_id)
SELECT DISTINCT sp.id, c.id
FROM seed_items s
JOIN suppliers sp ON sp.name = s.supplier_name
JOIN categories c ON c.name = s.category_name;

INSERT INTO supplier_variants (supplier_id, variant_id, last_cost, is_preferred, last_purchase_at, notes, created_by)
SELECT sp.id, sv.variant_id, sv.cost, TRUE, sv.received_on::timestamptz,
       'Proveedor fabricante de la referencia.', 'Carga local'
FROM seed_variants sv
JOIN suppliers sp ON sp.name = sv.supplier_name;

INSERT INTO inventory_movements (
  variant_id, movement_type, quantity, stock_before, stock_after, unit_cost, notes, created_by, created_at
)
SELECT variant_id, 'purchase', opening_stock, 0, opening_stock, cost,
       format('Entrada inicial · lote %s · vence %s', lot_code, to_char(expires_on, 'YYYY-MM-DD')),
       'Carga local', received_on::timestamptz
FROM seed_variants;

CREATE TEMP TABLE seed_customers (
  customer_key TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  city TEXT NOT NULL,
  address TEXT NOT NULL,
  purchase_count INT NOT NULL
) ON COMMIT DROP;

INSERT INTO seed_customers VALUES
  ('sat-101', 'María Fernanda López', 'San Antonio del Tequendama', 'Barrio Centro, San Antonio del Tequendama, Cundinamarca', 12),
  ('sat-102', 'Carlos Andrés Ruiz', 'San Antonio del Tequendama', 'Sector La Gran Vía, San Antonio del Tequendama, Cundinamarca', 8),
  ('sat-103', 'Diana Patricia Mora', 'San Antonio del Tequendama', 'Vereda San José, San Antonio del Tequendama, Cundinamarca', 5),
  ('lm-201', 'Jorge Eliécer Ramírez', 'La Mesa', 'Barrio Centro, La Mesa, Cundinamarca', 10),
  ('lm-202', 'Paola Andrea Díaz', 'La Mesa', 'Barrio El Recreo, La Mesa, Cundinamarca', 7),
  ('lm-203', 'Óscar Mauricio Peña', 'La Mesa', 'Sector La Esperanza, La Mesa, Cundinamarca', 4),
  ('ec-301', 'Sandra Milena Ortiz', 'El Colegio', 'Barrio Centro, El Colegio, Cundinamarca', 9),
  ('ec-302', 'Felipe Santiago Cruz', 'El Colegio', 'Sector Pradilla, El Colegio, Cundinamarca', 6),
  ('ec-303', 'Luz Marina Cárdenas', 'El Colegio', 'Vereda Santa Rita, El Colegio, Cundinamarca', 3),
  ('ana-401', 'Natalia Gómez Rincón', 'Anapoima', 'Barrio Centro, Anapoima, Cundinamarca', 11),
  ('ana-402', 'Ricardo Alberto León', 'Anapoima', 'Sector San Antonio, Anapoima, Cundinamarca', 5),
  ('ana-403', 'Mónica Alexandra Rojas', 'Anapoima', 'Vereda Las Mercedes, Anapoima, Cundinamarca', 4),
  ('ten-501', 'Gloria Esperanza Castro', 'Tena', 'Barrio Centro, Tena, Cundinamarca', 7),
  ('ten-502', 'David Esteban Pardo', 'Tena', 'Sector La Honda, Tena, Cundinamarca', 4),
  ('ten-503', 'Claudia Marcela Gil', 'Tena', 'Vereda Betulia, Tena, Cundinamarca', 3);

INSERT INTO customers (name, address, notes, created_by)
SELECT name, address, 'Registro ficticio de evaluación; datos personales de contacto omitidos.', 'Carga local'
FROM seed_customers;

CREATE TEMP TABLE seed_sale_source ON COMMIT DROP AS
SELECT
  c.id AS customer_id,
  sc.customer_key,
  sale_no,
  sc.customer_key || '-' || lpad(sale_no::TEXT, 2, '0') AS sale_key,
  CASE
    WHEN sc.customer_key = 'lm-201' AND sale_no = sc.purchase_count
      THEN TIMESTAMP '2026-12-05 12:08:00'
    ELSE TIMESTAMP '2026-09-10 08:00:00'
      + ((sale_no - 1) * 86 / GREATEST(sc.purchase_count - 1, 1)) * INTERVAL '1 day'
      + (7 + (sale_no % 9)) * INTERVAL '1 hour'
      + (sale_no * 7 % 60) * INTERVAL '1 minute'
  END AS created_at,
  CASE sale_no % 3
    WHEN 0 THEN 'transfer'::payment_method
    WHEN 1 THEN 'cash'::payment_method
    ELSE 'card'::payment_method
  END AS payment_method,
  CASE (sale_no + c.id) % 5
    WHEN 0 THEN 'Laura Méndez'
    WHEN 1 THEN 'Andrés Rojas'
    WHEN 2 THEN 'Camila Torres'
    WHEN 3 THEN 'Juan David Gil'
    ELSE 'Sofía Vargas'
  END AS created_by
FROM seed_customers sc
JOIN customers c ON c.name = sc.name
CROSS JOIN LATERAL generate_series(1, sc.purchase_count) AS generated(sale_no);

CREATE TEMP TABLE seed_sale_lines ON COMMIT DROP AS
SELECT
  source.sale_key,
  source.customer_id,
  source.created_at,
  source.payment_method,
  source.created_by,
  line_no,
  v.variant_id,
  v.sku,
  v.price AS unit_price,
  v.cost AS unit_cost,
  1 + ((source.sale_no + source.customer_id + line_no) % 3) AS quantity,
  v.price * (1 + ((source.sale_no + source.customer_id + line_no) % 3)) AS subtotal
FROM seed_sale_source source
CROSS JOIN LATERAL generate_series(1, 4) AS generated(line_no)
JOIN seed_variants v
  ON v.ordinal = ((source.sale_no * 7 + source.customer_id * 3 + line_no * 11) % 40) + 1;

CREATE TEMP TABLE seed_sale_totals ON COMMIT DROP AS
SELECT sale_key, customer_id, created_at, payment_method, created_by, SUM(subtotal)::BIGINT AS total
FROM seed_sale_lines
GROUP BY sale_key, customer_id, created_at, payment_method, created_by;

CREATE TEMP TABLE seed_sale_ids (sale_key TEXT PRIMARY KEY, sale_id INT NOT NULL) ON COMMIT DROP;

WITH inserted_sales AS (
  INSERT INTO sales (
    customer_id, subtotal, tax, discount, total, status, notes, created_by,
    created_at, gross_semantics, cash_received, change_given
  )
  SELECT
    customer_id, total, 0, 0, total, 'completed',
    'seed|' || sale_key, created_by, created_at, FALSE,
    CASE WHEN payment_method = 'cash' THEN total ELSE NULL END,
    CASE WHEN payment_method = 'cash' THEN 0 ELSE NULL END
  FROM seed_sale_totals
  RETURNING id, notes
)
INSERT INTO seed_sale_ids (sale_key, sale_id)
SELECT substring(notes FROM 6), id
FROM inserted_sales;

INSERT INTO sale_items (sale_id, variant_id, quantity, unit_price, discount, tax, subtotal, unit_cost)
SELECT ids.sale_id, lines.variant_id, lines.quantity, lines.unit_price, 0, 0, lines.subtotal, lines.unit_cost
FROM seed_sale_lines lines
JOIN seed_sale_ids ids USING (sale_key);

INSERT INTO sale_payments (sale_id, method, amount)
SELECT ids.sale_id, totals.payment_method, totals.total
FROM seed_sale_totals totals
JOIN seed_sale_ids ids USING (sale_key);

WITH sold AS (
  SELECT
    item.variant_id,
    item.sale_id,
    item.quantity,
    sale.created_at,
    SUM(item.quantity) OVER (
      PARTITION BY item.variant_id
      ORDER BY sale.created_at, item.sale_id
      ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
    ) AS cumulative_quantity
  FROM sale_items item
  JOIN sales sale ON sale.id = item.sale_id
  JOIN seed_sale_ids ids ON ids.sale_id = sale.id
)
INSERT INTO inventory_movements (
  variant_id, movement_type, quantity, stock_before, stock_after, unit_cost,
  sale_id, notes, created_by, created_at
)
SELECT
  sold.variant_id, 'sale', sold.quantity,
  seed.opening_stock - sold.cumulative_quantity + sold.quantity,
  seed.opening_stock - sold.cumulative_quantity,
  seed.cost, sold.sale_id, 'Salida por venta de evaluación', 'Carga local', sold.created_at
FROM sold
JOIN seed_variants seed USING (variant_id);

UPDATE product_variants variant
SET stock = seed.opening_stock - COALESCE(sold.quantity, 0)
FROM seed_variants seed
LEFT JOIN (
  SELECT variant_id, SUM(quantity)::INT AS quantity
  FROM sale_items item
  JOIN seed_sale_ids ids ON ids.sale_id = item.sale_id
  GROUP BY variant_id
) sold USING (variant_id)
WHERE variant.id = seed.variant_id;

UPDATE sales SET notes = NULL WHERE notes LIKE 'seed|%';

INSERT INTO debts (
  creditor_name, category, subcategory, nature, concept, original_amount,
  issued_on, due_on, document_ref, notes, idempotency_key, created_by
) VALUES
  ('Bavaria', 'business_operation', 'Compra de inventario', 'operating',
   'Saldo pendiente por compra de cervezas', 125000000, '2026-12-01', '2026-12-15',
   'FC-BAV-2026-1201', 'Obligación de referencia con abono parcial.', 'd4c7f7a2-cf37-4c36-8de0-ff6a84521a01', 'Carga local'),
  ('Ramo', 'business_operation', 'Compra de inventario', 'operating',
   'Saldo pendiente por ponqués y snacks', 68450000, '2026-11-28', '2026-12-12',
   'FC-RAM-2026-1128', 'Obligación de referencia por mercancía recibida.', 'd4c7f7a2-cf37-4c36-8de0-ff6a84521a02', 'Carga local'),
  ('Postobón', 'business_operation', 'Compra de inventario', 'operating',
   'Saldo pendiente por bebidas', 42000000, '2026-12-02', '2026-12-16',
   'FC-POS-2026-1202', 'Obligación de referencia por bebidas recibidas.', 'd4c7f7a2-cf37-4c36-8de0-ff6a84521a03', 'Carga local');

INSERT INTO debt_payments (
  debt_id, amount, paid_on, method, reference, notes, idempotency_key, created_by
)
SELECT id, 25000000, '2026-12-03', 'transfer', 'TR-BAV-2026-1203',
       'Abono de referencia.', 'd4c7f7a2-cf37-4c36-8de0-ff6a84521b01', 'Carga local'
FROM debts WHERE document_ref = 'FC-BAV-2026-1201';

UPDATE app_settings
SET business_name = 'Tienda La Esquina',
    address = 'La Mesa, Cundinamarca',
    currency = 'COP'
WHERE id = 1;

COMMIT;
