-- Escenario «equipo» de demo: 5 vendedores, 30 tiendas del Tequendama con ubicación, 10 productos de
-- dulcería y los 5 celulares de prueba vinculados. Generado por scripts/demo-equipo.ts (repo del celular).
-- Una sola transacción e idempotente. NO importa ventas: eso lo hace el usuario a mano.
-- Solo toca datos de demo: trabajadores *.demo, clientes 9101-9130, códigos 77099000..., celulares movil-*.demo.
BEGIN;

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

-- Vendedores (trabajadores de campo).
INSERT INTO field_workers (id, name, role, is_active) VALUES
 ('andrea.demo','Andrea Moreno Pinzón','Vendedor',TRUE),
 ('brayan.demo','Brayan Cifuentes Rojas','Vendedor',TRUE),
 ('camila.demo','Camila Suárez Vargas','Vendedor',TRUE),
 ('diego.demo','Diego Bernal Ortiz','Vendedor',TRUE),
 ('erika.demo','Erika Quintero Mejía','Vendedor',TRUE)
ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, role = EXCLUDED.role, is_active = TRUE, updated_at = NOW();

-- Tiendas de barrio: el municipio es lo que va tras la última coma de la dirección.
INSERT INTO customers (id, name, phone, address, notes, created_by, is_active) VALUES
 (9101,'Tienda Doña Lucía','3105550201','Carrera 21 # 8-45, Barrio Centro, La Mesa (Cundinamarca)','Tienda demo de ruta','demo',TRUE),
 (9102,'Miscelánea El Progreso','3105550202','Calle 9 # 22-10, Barrio San Isidro, La Mesa (Cundinamarca)','Tienda demo de ruta','demo',TRUE),
 (9103,'Supertienda Los Naranjos','3105550203','Carrera 24 # 12-31, Barrio Los Naranjos, La Mesa (Cundinamarca)','Tienda demo de ruta','demo',TRUE),
 (9104,'Minimercado La Cascada','3105550204','Calle 14 # 19-62, Barrio El Carmen, La Mesa (Cundinamarca)','Tienda demo de ruta','demo',TRUE),
 (9105,'Tienda El Paso Real','3105550205','Carrera 18 # 6-27, Barrio La Esperanza, La Mesa (Cundinamarca)','Tienda demo de ruta','demo',TRUE),
 (9106,'Víveres Don Aníbal','3105550206','Calle 7 # 25-18, Barrio Cabecera, La Mesa (Cundinamarca)','Tienda demo de ruta','demo',TRUE),
 (9107,'Abarrotes La Ceiba','3105550207','Carrera 20 # 15-40, Barrio Santa Rita, La Mesa (Cundinamarca)','Tienda demo de ruta','demo',TRUE),
 (9108,'Tienda La Bendición','3105550208','Calle 11 # 17-09, Barrio El Triunfo, La Mesa (Cundinamarca)','Tienda demo de ruta','demo',TRUE),
 (9109,'Autoservicio Mi Pueblo','3105550209','Carrera 22 # 10-55, Barrio Centro, La Mesa (Cundinamarca)','Tienda demo de ruta','demo',TRUE),
 (9110,'Tienda La Cabaña','3105550210','Carrera 3 # 4-12, Barrio Centro, Tena (Cundinamarca)','Tienda demo de ruta','demo',TRUE),
 (9111,'Miscelánea Villa Nueva','3105550211','Calle 5 # 2-30, Barrio Villa Nueva, Tena (Cundinamarca)','Tienda demo de ruta','demo',TRUE),
 (9112,'Supertienda El Cafetal','3105550212','Carrera 5 # 6-44, Barrio El Cafetal, Tena (Cundinamarca)','Tienda demo de ruta','demo',TRUE),
 (9113,'Minimercado Don Eliseo','3105550213','Calle 3 # 4-71, Barrio La Playa, Tena (Cundinamarca)','Tienda demo de ruta','demo',TRUE),
 (9114,'Tienda Los Alpes','3105550214','Carrera 2 # 7-18, Barrio Los Alpes, Tena (Cundinamarca)','Tienda demo de ruta','demo',TRUE),
 (9115,'Víveres La Fortuna','3105550215','Calle 6 # 5-09, Barrio La Fortuna, Tena (Cundinamarca)','Tienda demo de ruta','demo',TRUE),
 (9116,'Tienda El Salto','3105550216','Carrera 4 # 5-20, Barrio Centro, San Antonio del Tequendama (Cundinamarca)','Tienda demo de ruta','demo',TRUE),
 (9117,'Miscelánea Las Delicias','3105550217','Calle 6 # 3-41, Barrio Las Delicias, San Antonio del Tequendama (Cundinamarca)','Tienda demo de ruta','demo',TRUE),
 (9118,'Minimercado La Ruta','3105550218','Carrera 6 # 7-15, Barrio La Ruta, San Antonio del Tequendama (Cundinamarca)','Tienda demo de ruta','demo',TRUE),
 (9119,'Supertienda Sol y Luna','3105550219','Calle 4 # 6-58, Barrio El Mirador, San Antonio del Tequendama (Cundinamarca)','Tienda demo de ruta','demo',TRUE),
 (9120,'Tienda Doña Marleny','3105550220','Carrera 3 # 8-02, Barrio San José, San Antonio del Tequendama (Cundinamarca)','Tienda demo de ruta','demo',TRUE),
 (9121,'Abarrotes El Mirador','3105550221','Calle 8 # 5-37, Barrio Pueblo Nuevo, San Antonio del Tequendama (Cundinamarca)','Tienda demo de ruta','demo',TRUE),
 (9122,'Tienda La Perla','3105550222','Carrera 5 # 6-14, Barrio Centro, Mesitas del Colegio (Cundinamarca)','Tienda demo de ruta','demo',TRUE),
 (9123,'Miscelánea Los Pinos','3105550223','Calle 7 # 4-26, Barrio Los Pinos, Mesitas del Colegio (Cundinamarca)','Tienda demo de ruta','demo',TRUE),
 (9124,'Minimercado Villa Esperanza','3105550224','Carrera 7 # 8-50, Barrio Villa Esperanza, Mesitas del Colegio (Cundinamarca)','Tienda demo de ruta','demo',TRUE),
 (9125,'Víveres El Porvenir','3105550225','Calle 5 # 3-63, Barrio El Porvenir, Mesitas del Colegio (Cundinamarca)','Tienda demo de ruta','demo',TRUE),
 (9126,'Supertienda Doña Gilma','3105550226','Carrera 4 # 9-31, Barrio La Floresta, Mesitas del Colegio (Cundinamarca)','Tienda demo de ruta','demo',TRUE),
 (9127,'Tienda Don Rafa','3105550227','Calle 9 # 6-08, Barrio San Rafael, Mesitas del Colegio (Cundinamarca)','Tienda demo de ruta','demo',TRUE),
 (9128,'Tienda El Palmar','3105550228','Carrera 4 # 3-19, Barrio Centro, Anapoima (Cundinamarca)','Tienda demo de ruta','demo',TRUE),
 (9129,'Miscelánea Los Mangos','3105550229','Calle 5 # 5-44, Barrio Los Mangos, Anapoima (Cundinamarca)','Tienda demo de ruta','demo',TRUE),
 (9130,'Minimercado La Quinta','3105550230','Carrera 6 # 2-37, Barrio La Quinta, Anapoima (Cundinamarca)','Tienda demo de ruta','demo',TRUE)
ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, phone = EXCLUDED.phone, address = EXCLUDED.address, is_active = TRUE;

-- Ubicación: el servidor la conoce por workday_customers (clave TDA:<id>, la de la ruta enviada al celular).
INSERT INTO workday_customers (device_id, customer_key, customer_id, latitude, longitude) VALUES
 ('movil-andrea.demo','TDA:9101',9101,4.6334,-74.4646),
 ('movil-andrea.demo','TDA:9102',9102,4.6352,-74.467),
 ('movil-andrea.demo','TDA:9103',9103,4.6365,-74.4622),
 ('movil-andrea.demo','TDA:9104',9104,4.6312,-74.4614),
 ('movil-andrea.demo','TDA:9105',9105,4.6298,-74.4661),
 ('movil-andrea.demo','TDA:9106',9106,4.6342,-74.46),
 ('movil-brayan.demo','TDA:9107',9107,4.6324,-74.4682),
 ('movil-brayan.demo','TDA:9108',9108,4.6371,-74.4652),
 ('movil-brayan.demo','TDA:9109',9109,4.6303,-74.4633),
 ('movil-brayan.demo','TDA:9128',9128,4.5517,-74.5361),
 ('movil-brayan.demo','TDA:9129',9129,4.5534,-74.5389),
 ('movil-brayan.demo','TDA:9130',9130,4.5493,-74.5334),
 ('movil-camila.demo','TDA:9110',9110,4.6555,-74.3887),
 ('movil-camila.demo','TDA:9111',9111,4.6573,-74.3915),
 ('movil-camila.demo','TDA:9112',9112,4.6531,-74.386),
 ('movil-camila.demo','TDA:9113',9113,4.6519,-74.3904),
 ('movil-camila.demo','TDA:9114',9114,4.6586,-74.3869),
 ('movil-camila.demo','TDA:9115',9115,4.656,-74.3849),
 ('movil-diego.demo','TDA:9116',9116,4.6163,-74.3505),
 ('movil-diego.demo','TDA:9117',9117,4.618,-74.3538),
 ('movil-diego.demo','TDA:9118',9118,4.6139,-74.3483),
 ('movil-diego.demo','TDA:9119',9119,4.613,-74.3526),
 ('movil-diego.demo','TDA:9120',9120,4.6194,-74.3491),
 ('movil-diego.demo','TDA:9121',9121,4.6168,-74.3472),
 ('movil-erika.demo','TDA:9122',9122,4.5802,-74.4374),
 ('movil-erika.demo','TDA:9123',9123,4.5824,-74.4399),
 ('movil-erika.demo','TDA:9124',9124,4.5783,-74.4339),
 ('movil-erika.demo','TDA:9125',9125,4.5767,-74.4383),
 ('movil-erika.demo','TDA:9126',9126,4.5837,-74.4354),
 ('movil-erika.demo','TDA:9127',9127,4.5811,-74.4327)
ON CONFLICT (device_id, customer_key) DO UPDATE SET customer_id = EXCLUDED.customer_id, latitude = EXCLUDED.latitude, longitude = EXCLUDED.longitude;

INSERT INTO route_assignments (customer_id, worker_id) VALUES
 (9101,'andrea.demo'),
 (9102,'andrea.demo'),
 (9103,'andrea.demo'),
 (9104,'andrea.demo'),
 (9105,'andrea.demo'),
 (9106,'andrea.demo'),
 (9107,'brayan.demo'),
 (9108,'brayan.demo'),
 (9109,'brayan.demo'),
 (9128,'brayan.demo'),
 (9129,'brayan.demo'),
 (9130,'brayan.demo'),
 (9110,'camila.demo'),
 (9111,'camila.demo'),
 (9112,'camila.demo'),
 (9113,'camila.demo'),
 (9114,'camila.demo'),
 (9115,'camila.demo'),
 (9116,'diego.demo'),
 (9117,'diego.demo'),
 (9118,'diego.demo'),
 (9119,'diego.demo'),
 (9120,'diego.demo'),
 (9121,'diego.demo'),
 (9122,'erika.demo'),
 (9123,'erika.demo'),
 (9124,'erika.demo'),
 (9125,'erika.demo'),
 (9126,'erika.demo'),
 (9127,'erika.demo')
ON CONFLICT (customer_id) DO UPDATE SET worker_id = EXCLUDED.worker_id;

-- Celulares de prueba ya vinculados (misma huella que calcula el PC: 16 hex del SHA-256 de la clave pública).
INSERT INTO workday_devices (device_id, public_key, fingerprint, label, paired_by) VALUES
 ('movil-andrea.demo','fcc224908d0acccfcafb14d400b2355e22f3b69b86070912ebebd748a5b38a13','BC19-4224-E855-FC71','Celular de prueba (demo) - Andrea Moreno Pinzón','demo'),
 ('movil-brayan.demo','e86d09bd250c645d5f16f588dde142a8ebd93c68b8d248d136ac60bcc94c040a','D373-F866-73D0-6E4A','Celular de prueba (demo) - Brayan Cifuentes Rojas','demo'),
 ('movil-camila.demo','32332c6ad0301be8042de58ddc65216f8cc82c899c11acc965f32eba3f2ce899','3A08-D405-6AB7-D1BD','Celular de prueba (demo) - Camila Suárez Vargas','demo'),
 ('movil-diego.demo','5b6c4bcfbde0e0abc4982d710e77e9afe0044026dd078b2dd3e27f7ad00d8397','88B1-2D81-EFDE-721D','Celular de prueba (demo) - Diego Bernal Ortiz','demo'),
 ('movil-erika.demo','d08df0f0b3f3ec8c0075cc0581a7a3609bd37c2bc38ca03382795db82de27e80','18FF-1ED5-5E33-0B50','Celular de prueba (demo) - Erika Quintero Mejía','demo')
ON CONFLICT (device_id) DO UPDATE SET public_key = EXCLUDED.public_key, fingerprint = EXCLUDED.fingerprint,
  label = EXCLUDED.label, paired_by = EXCLUDED.paired_by, paired_at = NOW(), revoked_by = NULL, revoked_at = NULL;

COMMIT;
