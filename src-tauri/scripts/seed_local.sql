-- ============================================================
-- Datos de demostración: dulcería colombiana "Mundo de Sabores".
-- ATENCIÓN: BORRA productos, ventas, clientes, proveedores, deudas,
-- caja y auditoría. Conserva la licencia, los ajustes y las migraciones.
-- Uso:  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f src-tauri/scripts/seed_local.sql
-- ============================================================
\encoding UTF8
BEGIN;

-- Varias tablas prohíben borrar filas; se desactivan los triggers solo aquí.
SET LOCAL session_replication_role = replica;
TRUNCATE
  sale_payments, sale_items, inventory_movements, cash_movements, cash_session_reports,
  sales, cash_sessions, stocktake_lines, stocktakes, purchase_list_items, purchase_lists,
  supplier_variants, supplier_categories, suppliers, debt_payments, debts, customers,
  product_variants, products, categories, ai_advice_daily, audit_events
RESTART IDENTITY CASCADE;
SET LOCAL session_replication_role = origin;

INSERT INTO categories (name, description) VALUES
  ('Dulces y chocolates', 'Chupetas, caramelos, gomas y chocolatinas'),
  ('Dulces típicos', 'Bocadillos, arequipes, cocadas y dulces tradicionales'),
  ('Paquetes y snacks', 'Papas, platanitos y pasabocas empacados'),
  ('Galletas y ponqués', 'Galletería y panadería empacada'),
  ('Bebidas', 'Gaseosas, jugos, maltas y agua'),
  ('Medicamentos', 'Productos de venta libre'),
  ('Aseo y cuidado personal', 'Higiene y cuidado diario'),
  ('Sin categoría', 'Productos sin categoría asignada');

INSERT INTO suppliers (name, city, payment_terms_days, lead_time_days, priority, notes, created_by) VALUES
  ('Bavaria', 'Bogotá', 30, 2, 'preferred', 'Fabricante colombiano; condiciones comerciales simuladas para el entorno local.', 'Carga local'),
  ('Colombina', 'La Paila, Valle del Cauca', 30, 3, 'preferred', 'Fabricante colombiano; condiciones comerciales simuladas para el entorno local.', 'Carga local'),
  ('Ramo', 'Bogotá', 21, 2, 'preferred', 'Fabricante colombiano; condiciones comerciales simuladas para el entorno local.', 'Carga local'),
  ('Postobón', 'Medellín', 21, 2, 'preferred', 'Fabricante colombiano; condiciones comerciales simuladas para el entorno local.', 'Carga local'),
  ('Compañía Nacional de Chocolates', 'Medellín', 30, 3, 'normal', 'Fabricante colombiano; condiciones comerciales simuladas para el entorno local.', 'Carga local'),
  ('Aldor', 'Cali', 21, 3, 'normal', 'Fabricante colombiano; condiciones comerciales simuladas para el entorno local.', 'Carga local'),
  ('Compañía de Galletas Noel', 'Medellín', 30, 3, 'normal', 'Fabricante colombiano; condiciones comerciales simuladas para el entorno local.', 'Carga local'),
  ('Super de Alimentos', 'Manizales', 21, 3, 'normal', 'Fabricante colombiano; condiciones comerciales simuladas para el entorno local.', 'Carga local'),
  ('PepsiCo Alimentos', 'Bogotá', 15, 2, 'preferred', 'Distribuidor de paquetes; condiciones simuladas.', 'Carga local'),
  ('Yupi', 'Cali', 15, 3, 'normal', 'Fabricante colombiano de pasabocas; condiciones simuladas.', 'Carga local'),
  ('Dulces del Valle', 'Vélez, Santander', 15, 4, 'normal', 'Proveedor ficticio de dulces típicos.', 'Carga local'),
  ('Alpina', 'Sopó, Cundinamarca', 15, 2, 'normal', 'Fabricante colombiano; condiciones simuladas.', 'Carga local'),
  ('Droguería Mayorista Central', 'Bogotá', 30, 2, 'preferred', 'Distribuidor ficticio de medicamentos y aseo.', 'Carga local');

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
  ('Bon Bon Bum', 'Colombina', 'Dulces y chocolates', 'Chupeta con centro masticable.', 'Colombina', 'Unidad 17 g', 'Fresa', 'COL-BBB-FRE-017', 1800, 1050, 110, 18, 'LT-COL-BBB-FRE-2610', '2026-10-01', '2027-10-01'),
  ('Bon Bon Bum', 'Colombina', 'Dulces y chocolates', 'Chupeta con centro masticable.', 'Colombina', 'Unidad 17 g', 'Mango', 'COL-BBB-MAN-017', 1800, 1050, 105, 18, 'LT-COL-BBB-MAN-2610', '2026-10-01', '2027-10-01'),
  ('Chocoramo', 'Ramo', 'Galletas y ponqués', 'Ponqué cubierto de chocolate.', 'Ramo', 'Tajada 65 g', 'Original', 'RAM-CHO-ORI-065', 3200, 2250, 84, 12, 'LT-RAM-CHO-ORI-2610', '2026-10-01', '2027-01-30'),
  ('Chocoramo', 'Ramo', 'Galletas y ponqués', 'Ponqué cubierto de chocolate.', 'Ramo', 'Paquete x 6', 'Mini', 'RAM-CHO-MIN-006', 12500, 8900, 62, 8, 'LT-RAM-CHO-MIN-2610', '2026-10-01', '2027-01-30'),
  ('Chocolatina Jet', 'Jet', 'Dulces y chocolates', 'Chocolatina de consumo individual y para compartir.', 'Compañía Nacional de Chocolates', 'Unidad 12 g', 'Chocolate de leche', 'JET-LEC-012', 1500, 920, 120, 20, 'LT-JET-LEC-2610', '2026-10-01', '2027-08-01'),
  ('Chocolatina Jet', 'Jet', 'Dulces y chocolates', 'Chocolatina de consumo individual y para compartir.', 'Compañía Nacional de Chocolates', 'Caja x 12', 'Chocolate de leche', 'JET-LEC-012X12', 16800, 10800, 62, 8, 'LT-JET-CAJ-2610', '2026-10-01', '2027-08-01'),
  ('Supercoco', 'Colombina', 'Dulces y chocolates', 'Dulce de coco tradicional colombiano.', 'Colombina', 'Unidad 20 g', 'Tradicional', 'COL-SCO-TRA-020', 1200, 700, 120, 20, 'LT-COL-SCO-TRA-2610', '2026-10-01', '2027-08-01'),
  ('Supercoco', 'Colombina', 'Dulces y chocolates', 'Dulce de coco tradicional colombiano.', 'Colombina', 'Bolsa x 12', 'Mini', 'COL-SCO-MIN-012', 11800, 7900, 66, 8, 'LT-COL-SCO-MIN-2610', '2026-10-01', '2027-08-01'),
  ('Nucita', 'Colombina', 'Dulces y chocolates', 'Crema dulce de chocolate para consumo individual.', 'Colombina', 'Vasito 14 g', 'Chocolate y vainilla', 'COL-NUC-VAS-014', 1700, 980, 100, 16, 'LT-COL-NUC-VAS-2610', '2026-10-01', '2027-08-01'),
  ('Nucita', 'Colombina', 'Dulces y chocolates', 'Crema dulce de chocolate para consumo individual.', 'Colombina', 'Bandeja x 12', 'Chocolate y vainilla', 'COL-NUC-VAS-12U', 18600, 11800, 58, 8, 'LT-COL-NUC-BAN-2610', '2026-10-01', '2027-08-01'),
  ('Barrilete', 'Super de Alimentos', 'Dulces y chocolates', 'Dulce masticable de colores.', 'Super de Alimentos', 'Unidad 12 g', 'Frutas', 'SUP-BAR-FRU-012', 1000, 560, 120, 22, 'LT-SUP-BAR-FRU-2610', '2026-10-01', '2027-08-01'),
  ('Barrilete', 'Super de Alimentos', 'Dulces y chocolates', 'Dulce masticable de colores.', 'Super de Alimentos', 'Bolsa x 24', 'Surtido', 'SUP-BAR-SUR-024', 19800, 13200, 58, 8, 'LT-SUP-BAR-SUR-2610', '2026-10-01', '2027-08-01'),
  ('Gomitas Trululu', 'Aldor', 'Dulces y chocolates', 'Gomitas surtidas para compartir.', 'Aldor', 'Bolsa 80 g', 'Ositos', 'ALD-TRU-OSI-080', 4200, 2700, 84, 12, 'LT-ALD-TRU-OSI-2610', '2026-10-01', '2027-08-01'),
  ('Gomitas Trululu', 'Aldor', 'Dulces y chocolates', 'Gomitas surtidas para compartir.', 'Aldor', 'Bolsa 80 g', 'Gusanitos', 'ALD-TRU-GUS-080', 4200, 2700, 82, 12, 'LT-ALD-TRU-GUS-2610', '2026-10-01', '2027-08-01'),
  ('Chocmelos', 'Colombina', 'Dulces y chocolates', 'Malvaviscos cubiertos de chocolate.', 'Colombina', 'Bolsa 50 g', 'Original', 'COL-CHM-IND-050', 3900, 2500, 82, 12, 'LT-COL-CHM-IND-2610', '2026-10-01', '2027-06-01'),
  ('Chocmelos', 'Colombina', 'Dulces y chocolates', 'Malvaviscos cubiertos de chocolate.', 'Colombina', 'Bolsa 150 g', 'Familiar', 'COL-CHM-FAM-150', 8900, 6100, 65, 10, 'LT-COL-CHM-FAM-2610', '2026-10-01', '2027-06-01'),
  ('Coffee Delight', 'Colombina', 'Dulces y chocolates', 'Caramelo con sabor a café.', 'Colombina', 'Unidad', 'Café', 'COL-CFD-UNI-001', 800, 430, 120, 24, 'LT-COL-CFD-UNI-2610', '2026-10-01', '2027-10-01'),
  ('Coffee Delight', 'Colombina', 'Dulces y chocolates', 'Caramelo con sabor a café.', 'Colombina', 'Bolsa x 24', 'Café', 'COL-CFD-BOL-024', 15400, 10200, 60, 8, 'LT-COL-CFD-BOL-2610', '2026-10-01', '2027-10-01'),
  ('Gansito', 'Ramo', 'Galletas y ponqués', 'Ponqué relleno y cubierto de chocolate.', 'Ramo', 'Unidad 50 g', 'Original', 'RAM-GAN-ORI-050', 3000, 2050, 86, 14, 'LT-RAM-GAN-ORI-2610', '2026-10-01', '2027-01-30'),
  ('Gansito', 'Ramo', 'Galletas y ponqués', 'Ponqué relleno y cubierto de chocolate.', 'Ramo', 'Paquete x 6', 'Original', 'RAM-GAN-ORI-006', 16900, 11900, 58, 8, 'LT-RAM-GAN-MUL-2610', '2026-10-01', '2027-01-30'),
  ('Galletas Festival', 'Noel', 'Galletas y ponqués', 'Galletas rellenas para lonchera y consumo familiar.', 'Compañía de Galletas Noel', 'Paquete 403 g', 'Chocolate', 'NOE-FES-CHO-403', 8900, 6200, 68, 10, 'LT-NOE-FES-CHO-2610', '2026-10-01', '2027-08-01'),
  ('Galletas Festival', 'Noel', 'Galletas y ponqués', 'Galletas rellenas para lonchera y consumo familiar.', 'Compañía de Galletas Noel', 'Paquete 403 g', 'Vainilla', 'NOE-FES-VAI-403', 8900, 6200, 66, 10, 'LT-NOE-FES-VAI-2610', '2026-10-01', '2027-08-01'),
  ('Ponqué Gala', 'Ramo', 'Galletas y ponqués', 'Ponqué individual empacado.', 'Ramo', 'Unidad 35 g', 'Vainilla', 'RAM-GAL-VAI-035', 1800, 1150, 92, 14, 'LT-RAM-GAL-VAI-2610', '2026-10-01', '2027-01-30'),
  ('Ponqué Gala', 'Ramo', 'Galletas y ponqués', 'Ponqué individual empacado.', 'Ramo', 'Unidad 35 g', 'Chocolate', 'RAM-GAL-CHO-035', 1800, 1150, 90, 14, 'LT-RAM-GAL-CHO-2610', '2026-10-01', '2027-01-30'),
  ('Tostacos', 'Ramo', 'Paquetes y snacks', 'Snack de maíz tostado.', 'Ramo', 'Bolsa 35 g', 'Limón', 'RAM-TOS-LIM-035', 2000, 1250, 85, 12, 'LT-RAM-TOS-LIM-2610', '2026-10-01', '2027-06-01'),
  ('Tostacos', 'Ramo', 'Paquetes y snacks', 'Snack de maíz tostado.', 'Ramo', 'Bolsa 120 g', 'Natural familiar', 'RAM-TOS-NAT-120', 5900, 4100, 65, 10, 'LT-RAM-TOS-NAT-2610', '2026-10-01', '2027-06-01'),
  ('Maizitos', 'Ramo', 'Paquetes y snacks', 'Pasabocas de maíz para compartir.', 'Ramo', 'Bolsa 40 g', 'Queso', 'RAM-MAI-QSO-040', 2200, 1390, 80, 12, 'LT-RAM-MAI-QSO-2610', '2026-10-01', '2027-06-01'),
  ('Maizitos', 'Ramo', 'Paquetes y snacks', 'Pasabocas de maíz para compartir.', 'Ramo', 'Bolsa 40 g', 'BBQ', 'RAM-MAI-BBQ-040', 2200, 1390, 80, 12, 'LT-RAM-MAI-BBQ-2610', '2026-10-01', '2027-06-01'),
  ('Pony Malta', 'Bavaria', 'Bebidas', 'Bebida de malta sin alcohol.', 'Bavaria', 'Lata 330 ml', 'Original', 'BAV-PON-LAT-330', 2800, 1800, 92, 14, 'LT-BAV-PON-LAT-2610', '2026-10-01', '2027-08-01'),
  ('Pony Malta', 'Bavaria', 'Bebidas', 'Bebida de malta sin alcohol.', 'Bavaria', 'Botella 1 L', 'Original', 'BAV-PON-BOT-1L', 5200, 3500, 70, 10, 'LT-BAV-PON-BOT-2610', '2026-10-01', '2027-08-01'),
  ('Hit', 'Postobón', 'Bebidas', 'Bebida de fruta en empaque individual.', 'Postobón', 'Caja 237 ml', 'Mango', 'POS-HIT-MAN-237', 2200, 1400, 94, 14, 'LT-POS-HIT-MAN-2610', '2026-10-01', '2027-07-01'),
  ('Hit', 'Postobón', 'Bebidas', 'Bebida de fruta en empaque individual.', 'Postobón', 'Caja 237 ml', 'Mora', 'POS-HIT-MOR-237', 2200, 1400, 90, 14, 'LT-POS-HIT-MOR-2610', '2026-10-01', '2027-07-01'),
  ('Papas Margarita', 'Margarita', 'Paquetes y snacks', 'Papas fritas de paquete.', 'PepsiCo Alimentos', 'Bolsa 105 g', 'Natural', 'PEP-MAR-NAT-105', 4800, 3300, 96, 18, 'LT-PEP-MAR-NAT-105-2610', '2026-10-01', '2027-04-01'),
  ('Papas Margarita', 'Margarita', 'Paquetes y snacks', 'Papas fritas de paquete.', 'PepsiCo Alimentos', 'Bolsa 39 g', 'Pollo', 'PEP-MAR-POL-039', 2400, 1600, 96, 18, 'LT-PEP-MAR-POL-039-2610', '2026-10-01', '2027-04-01'),
  ('Papas Margarita', 'Margarita', 'Paquetes y snacks', 'Papas fritas de paquete.', 'PepsiCo Alimentos', 'Bolsa 39 g', 'Limón', 'PEP-MAR-LIM-039', 2400, 1600, 96, 18, 'LT-PEP-MAR-LIM-039-2610', '2026-10-01', '2027-04-01'),
  ('Papas Margarita', 'Margarita', 'Paquetes y snacks', 'Papas fritas de paquete.', 'PepsiCo Alimentos', 'Bolsa 39 g', 'BBQ', 'PEP-MAR-BBQ-039', 2400, 1600, 96, 18, 'LT-PEP-MAR-BBQ-039-2610', '2026-10-01', '2027-04-01'),
  ('De Todito', 'De Todito', 'Paquetes y snacks', 'Mezcla de pasabocas.', 'PepsiCo Alimentos', 'Bolsa 45 g', 'Natural', 'PEP-TOD-NAT-045', 2600, 1750, 100, 18, 'LT-PEP-TOD-NAT-045-2610', '2026-10-01', '2027-08-01'),
  ('De Todito', 'De Todito', 'Paquetes y snacks', 'Mezcla de pasabocas.', 'PepsiCo Alimentos', 'Bolsa 165 g', 'BBQ familiar', 'PEP-TOD-BBQ-165', 8200, 5800, 60, 10, 'LT-PEP-TOD-BBQ-165-2610', '2026-10-01', '2027-08-01'),
  ('Choclitos', 'Frito Lay', 'Paquetes y snacks', 'Pasabocas de maíz con limón.', 'PepsiCo Alimentos', 'Bolsa 27 g', 'Limón', 'PEP-CHO-LIM-027', 1500, 950, 110, 20, 'LT-PEP-CHO-LIM-027-2610', '2026-10-01', '2027-08-01'),
  ('Cheese Tris', 'Frito Lay', 'Paquetes y snacks', 'Pasabocas de queso.', 'PepsiCo Alimentos', 'Bolsa 42 g', 'Queso', 'PEP-CHT-QSO-042', 2300, 1500, 80, 14, 'LT-PEP-CHT-QSO-042-2610', '2026-10-01', '2027-08-01'),
  ('Yupis', 'Yupi', 'Paquetes y snacks', 'Pasabocas de maíz con queso.', 'Yupi', 'Bolsa 40 g', 'Queso', 'YUP-YUP-QSO-040', 1900, 1200, 90, 16, 'LT-YUP-YUP-QSO-040-2610', '2026-10-01', '2027-08-01'),
  ('Platanitos', 'Yupi', 'Paquetes y snacks', 'Rodajas de plátano fritas.', 'Yupi', 'Bolsa 50 g', 'Maduro', 'YUP-PLA-MAD-050', 2400, 1550, 75, 12, 'LT-YUP-PLA-MAD-050-2610', '2026-10-01', '2027-08-01'),
  ('Bocadillo veleño', 'Dulces del Valle', 'Dulces típicos', 'Bocadillo de guayaba envuelto en hoja.', 'Dulces del Valle', 'Caja x 18', 'Guayaba', 'DDV-BOC-GUA-018', 9800, 6500, 55, 10, 'LT-DDV-BOC-GUA-018-2610', '2026-10-01', '2027-08-01'),
  ('Bocadillo con queso', 'Dulces del Valle', 'Dulces típicos', 'Bocadillo individual.', 'Dulces del Valle', 'Unidad 40 g', 'Guayaba', 'DDV-BOC-UNI-040', 900, 550, 140, 30, 'LT-DDV-BOC-UNI-040-2610', '2026-10-01', '2027-08-01'),
  ('Cocadas', 'Dulces del Valle', 'Dulces típicos', 'Cocadas artesanales.', 'Dulces del Valle', 'Bolsa x 6', 'Surtida', 'DDV-COC-SUR-006', 6500, 4200, 48, 8, 'LT-DDV-COC-SUR-006-2610', '2026-10-01', '2027-02-01'),
  ('Panelitas de leche', 'Dulces del Valle', 'Dulces típicos', 'Dulce de leche en cubos.', 'Dulces del Valle', 'Bolsa x 10', 'Leche', 'DDV-PAN-LEC-010', 7200, 4700, 50, 8, 'LT-DDV-PAN-LEC-010-2610', '2026-10-01', '2027-02-01'),
  ('Obleas', 'Dulces del Valle', 'Dulces típicos', 'Obleas para rellenar.', 'Dulces del Valle', 'Paquete x 20', 'Natural', 'DDV-OBL-NAT-020', 5400, 3500, 45, 8, 'LT-DDV-OBL-NAT-020-2610', '2026-10-01', '2027-08-01'),
  ('Arequipe Alpina', 'Alpina', 'Dulces típicos', 'Dulce de leche.', 'Alpina', 'Vaso 50 g', 'Tradicional', 'ALP-ARE-TRA-050', 2100, 1400, 80, 14, 'LT-ALP-ARE-TRA-050-2610', '2026-10-01', '2027-03-01'),
  ('Arequipe Alpina', 'Alpina', 'Dulces típicos', 'Dulce de leche.', 'Alpina', 'Tarro 220 g', 'Tradicional', 'ALP-ARE-TRA-220', 8400, 5900, 44, 8, 'LT-ALP-ARE-TRA-220-2610', '2026-10-01', '2027-03-01'),
  ('Dolex', 'Dolex', 'Medicamentos', 'Acetaminofén 500 mg. Venta libre.', 'Droguería Mayorista Central', 'Caja x 10 tabletas', '500 mg', 'MED-DOL-500-010', 5500, 3800, 90, 15, 'LT-MED-DOL-500-010-2610', '2026-10-01', '2028-03-01'),
  ('Dolex Gripa', 'Dolex', 'Medicamentos', 'Alivio de síntomas gripales. Venta libre.', 'Droguería Mayorista Central', 'Sobre x 2 tabletas', 'Gripa', 'MED-DOL-GRI-002', 2200, 1450, 120, 24, 'LT-MED-DOL-GRI-002-2610', '2026-10-01', '2028-01-01'),
  ('Advil', 'Advil', 'Medicamentos', 'Ibuprofeno 200 mg. Venta libre.', 'Droguería Mayorista Central', 'Caja x 10 cápsulas', '200 mg', 'MED-ADV-200-010', 12500, 9200, 45, 8, 'LT-MED-ADV-200-010-2610', '2026-10-01', '2028-05-01'),
  ('Alka-Seltzer', 'Bayer', 'Medicamentos', 'Antiácido efervescente.', 'Droguería Mayorista Central', 'Sobre x 2 tabletas', 'Original', 'MED-ALK-ORI-002', 1800, 1150, 150, 30, 'LT-MED-ALK-ORI-002-2610', '2026-10-01', '2028-02-01'),
  ('Sal de frutas Lua', 'Lua', 'Medicamentos', 'Antiácido en polvo.', 'Droguería Mayorista Central', 'Sobre 5 g', 'Limón', 'MED-LUA-LIM-005', 900, 550, 160, 30, 'LT-MED-LUA-LIM-005-2610', '2026-10-01', '2028-02-01'),
  ('Bonfiest', 'Bonfiest', 'Medicamentos', 'Alivio del malestar estomacal.', 'Droguería Mayorista Central', 'Sobre', 'Naranja', 'MED-BON-NAR-001', 3200, 2200, 80, 15, 'LT-MED-BON-NAR-001-2610', '2026-10-01', '2027-12-01'),
  ('Noraver Garganta', 'Noraver', 'Medicamentos', 'Pastillas para la garganta.', 'Droguería Mayorista Central', 'Sobre x 8', 'Miel limón', 'MED-NOR-MIE-008', 4600, 3100, 70, 12, 'LT-MED-NOR-MIE-008-2610', '2026-10-01', '2027-11-01'),
  ('Vick VapoRub', 'Vick', 'Medicamentos', 'Ungüento mentolado.', 'Droguería Mayorista Central', 'Lata 12 g', 'Mentol', 'MED-VIC-MEN-012', 4900, 3400, 50, 8, 'LT-MED-VIC-MEN-012-2610', '2026-10-01', '2028-06-01'),
  ('Suero oral', 'Pedialyte', 'Medicamentos', 'Solución de rehidratación.', 'Droguería Mayorista Central', 'Frasco 500 ml', 'Fresa', 'MED-SUE-FRE-500', 9600, 6900, 36, 6, 'LT-MED-SUE-FRE-500-2610', '2026-10-01', '2027-09-01'),
  ('Curitas', 'Curad', 'Medicamentos', 'Apósitos adhesivos.', 'Droguería Mayorista Central', 'Caja x 20', 'Surtidas', 'MED-CUR-SUR-020', 3800, 2500, 60, 10, 'LT-MED-CUR-SUR-020-2610', '2026-10-01', '2029-01-01'),
  ('Crema dental Colgate', 'Colgate', 'Aseo y cuidado personal', 'Crema dental.', 'Droguería Mayorista Central', 'Tubo 75 ml', 'Triple acción', 'ASE-COL-TRI-075', 5900, 4200, 48, 8, 'LT-ASE-COL-TRI-075-2610', '2026-10-01', '2028-01-01'),
  ('Jabón Protex', 'Protex', 'Aseo y cuidado personal', 'Jabón en barra.', 'Droguería Mayorista Central', 'Barra 110 g', 'Avena', 'ASE-PRO-AVE-110', 3600, 2500, 60, 10, 'LT-ASE-PRO-AVE-110-2610', '2026-10-01', '2028-01-01'),
  ('Toallitas húmedas', 'Pequeñín', 'Aseo y cuidado personal', 'Toallitas para bebé.', 'Droguería Mayorista Central', 'Paquete x 50', 'Aloe', 'ASE-TOA-ALO-050', 6800, 4700, 40, 8, 'LT-ASE-TOA-ALO-050-2610', '2026-10-01', '2028-01-01'),
  ('Papel higiénico Familia', 'Familia', 'Aseo y cuidado personal', 'Papel higiénico.', 'Droguería Mayorista Central', 'Paquete x 4', 'Triple hoja', 'ASE-FAM-TRI-004', 7900, 5700, 52, 10, 'LT-ASE-FAM-TRI-004-2610', '2026-10-01', '2029-01-01');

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
    'variedad', s.flavor
  ),
  s.sku,
  s.price_cop * 100,
  s.cost_cop * 100,
  s.opening_stock,
  s.stock_min
FROM seed_items s
JOIN seed_product_ids p USING (product_name);

-- Mismos códigos que usan las jornadas de los vendedores de ruta.
UPDATE product_variants v SET barcode = codes.barcode
FROM (VALUES
  ('ALD-TRU-OSI-080', '7700000000043'),
  ('PEP-MAR-NAT-105', '7700000000050'),
  ('PEP-TOD-NAT-045', '7700000000067'),
  ('MED-DOL-500-010', '7700000000012'),
  ('BAV-PON-LAT-330', '7700000000029'),
  ('COL-BBB-FRE-017', '7700000000036')
) AS codes(sku, barcode)
WHERE v.sku = codes.sku;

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
    ELSE TIMESTAMP '2026-09-13 08:00:00'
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
  ON v.ordinal = ((source.sale_no * 7 + source.customer_id * 3 + line_no * 11) % (SELECT count(*) FROM seed_variants)) + 1;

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
   'Saldo pendiente por bebidas de malta', 125000000, '2026-12-01', '2026-12-15',
   'FC-BAV-2026-1201', 'Obligación de referencia con abono parcial.', 'd4c7f7a2-cf37-4c36-8de0-ff6a84521a01', 'Carga local'),
  ('Ramo', 'business_operation', 'Compra de inventario', 'operating',
   'Saldo pendiente por ponqués y snacks', 68450000, '2026-11-28', '2026-12-12',
   'FC-RAM-2026-1128', 'Obligación de referencia por mercancía recibida.', 'd4c7f7a2-cf37-4c36-8de0-ff6a84521a02', 'Carga local'),
  ('Postobón', 'business_operation', 'Compra de inventario', 'operating',
   'Saldo pendiente por jugos', 42000000, '2026-12-02', '2026-12-16',
   'FC-POS-2026-1202', 'Obligación de referencia por bebidas recibidas.', 'd4c7f7a2-cf37-4c36-8de0-ff6a84521a03', 'Carga local');

INSERT INTO debt_payments (
  debt_id, amount, paid_on, method, reference, notes, idempotency_key, created_by
)
SELECT id, 25000000, '2026-12-03', 'transfer', 'TR-BAV-2026-1203',
       'Abono de referencia.', 'd4c7f7a2-cf37-4c36-8de0-ff6a84521b01', 'Carga local'
FROM debts WHERE document_ref = 'FC-BAV-2026-1201';

UPDATE app_settings
SET business_name = 'Mundo de Sabores',
    address = 'La Mesa, Cundinamarca',
    currency = 'COP'
WHERE id = 1;

-- Unas pocas referencias quedan bajas o agotadas para mostrar las alertas.
CREATE TEMP TABLE seed_shortage ON COMMIT DROP AS
SELECT v.id AS variant_id, v.stock AS stock_before, v.cost, t.stock_after
FROM (VALUES
  ('MED-ADV-200-010', 0), ('DDV-COC-SUR-006', 4), ('PEP-MAR-POL-039', 7), ('MED-SUE-FRE-500', 3)
) AS t(sku, stock_after)
JOIN product_variants v ON v.sku = t.sku;

INSERT INTO inventory_movements (
  variant_id, movement_type, quantity, stock_before, stock_after, unit_cost, notes, created_by, created_at
)
SELECT variant_id, 'manual_out', stock_before - stock_after, stock_before, stock_after, cost,
       'Despacho a rutas', 'Carga local', TIMESTAMP '2026-12-09 07:00:00'
FROM seed_shortage;

UPDATE product_variants v SET stock = s.stock_after
FROM seed_shortage s WHERE v.id = s.variant_id;

COMMIT;
