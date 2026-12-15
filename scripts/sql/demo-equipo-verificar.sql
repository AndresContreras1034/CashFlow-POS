-- Verificación del escenario «equipo» (solo lectura).
\echo == trabajadores (esperado 5 + camilo.demo)
SELECT id, name, role, is_active FROM field_workers WHERE id LIKE '%.demo' ORDER BY id;
\echo == tiendas por vendedor y municipio (esperado 6 por vendedor, 30 con ubicación)
SELECT a.worker_id, trim(split_part(c.address, ',', 3)) AS municipio_dir, count(*) tiendas, count(l.latitude) con_ubicacion
FROM customers c JOIN route_assignments a ON a.customer_id = c.id
LEFT JOIN LATERAL (SELECT latitude FROM workday_customers WHERE customer_id = c.id AND latitude IS NOT NULL LIMIT 1) l ON TRUE
WHERE c.id BETWEEN 9101 AND 9130 AND c.is_active GROUP BY 1, 2 ORDER BY 1, 2;
\echo == rangos de coordenadas (Tequendama: lat 4.50-4.70, lng -74.62 a -74.30; Bogota queda fuera)
SELECT count(*) tiendas, min(latitude) lat_min, max(latitude) lat_max, min(longitude) lng_min, max(longitude) lng_max,
       count(*) FILTER (WHERE latitude NOT BETWEEN 4.50 AND 4.70 OR longitude NOT BETWEEN -74.62 AND -74.30) fuera
FROM workday_customers WHERE customer_id BETWEEN 9101 AND 9130;
SELECT count(*) AS direcciones_con_bogota FROM customers WHERE id BETWEEN 9101 AND 9130 AND is_active AND address ILIKE '%bogot%';
\echo == celulares vinculados
SELECT device_id, fingerprint, revoked_at IS NULL AS vigente FROM workday_devices WHERE device_id <> 'movil-camilo.demo' ORDER BY 1;
\echo == ventas importadas del equipo (esperado 0 antes de importar)
SELECT count(*) AS ventas_equipo FROM imported_workday_sales WHERE device_id IN
  ('movil-andrea.demo','movil-brayan.demo','movil-camila.demo','movil-diego.demo','movil-erika.demo');
SELECT count(*) AS jornadas_equipo FROM workday_sales_imports WHERE device_id IN
  ('movil-andrea.demo','movil-brayan.demo','movil-camila.demo','movil-diego.demo','movil-erika.demo');
\echo == stock demo
SELECT v.barcode, p.name, v.stock FROM product_variants v JOIN products p ON p.id = v.product_id
WHERE v.barcode LIKE '77099000%' ORDER BY 1;
