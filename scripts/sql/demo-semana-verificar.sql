-- Verificación de la demo (solo lectura).
\echo == ventas completadas por día (esperado 3,4,3,4,3,2,4 = 23)
SELECT (s.created_at AT TIME ZONE 'America/Bogota')::date AS dia, count(*) ventas, sum(s.total) total
FROM sales s JOIN imported_workday_sales i ON i.sale_id = s.id AND i.device_id='movil-camilo.demo'
WHERE s.status='completed' GROUP BY 1 ORDER BY 1;
\echo == ventas por tienda
SELECT c.id, c.name, count(*) ventas, sum(s.total) total
FROM sales s JOIN customers c ON c.id=s.customer_id JOIN imported_workday_sales i ON i.sale_id=s.id
GROUP BY 1,2 ORDER BY 1;
\echo == tiendas con ubicación y trabajador
SELECT c.id, c.name, c.address, l.latitude, l.longitude, a.worker_id
FROM customers c JOIN route_assignments a ON a.customer_id=c.id
LEFT JOIN workday_customers l ON l.customer_id=c.id WHERE c.id BETWEEN 9001 AND 9004 ORDER BY 1;
\echo == stock demo (esperado: -57,-18,8,-2,-4,4,-9,-11,-2,-12)
SELECT v.barcode, p.name, v.stock FROM product_variants v JOIN products p ON p.id=v.product_id
WHERE v.barcode LIKE '77099000%' ORDER BY 1;
SELECT count(*) FILTER (WHERE stock<0) AS productos_en_negativo FROM product_variants WHERE barcode LIKE '77099000%';
\echo == visitas / jornadas
SELECT count(*) visitas FROM workday_visits WHERE device_id='movil-camilo.demo';
SELECT count(*) jornadas FROM workday_sales_imports WHERE device_id='movil-camilo.demo';
