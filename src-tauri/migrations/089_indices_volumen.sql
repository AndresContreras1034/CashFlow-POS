-- E7 (prueba de volumen, 156.000 ventas): al importar una jornada, la búsqueda de
-- «ya recibida en otra jornada» (por contenido: fecha + total + número de la venta)
-- recorría completa `imported_workday_sales` (≈157.000 filas) por cada venta
-- importada: ~15 s para 300 ventas. Se parte de `sales` (índice por fecha) y se
-- llega a la fila importada por su venta; `sale_id` es una llave foránea sin índice.
-- Solo cambia el plan: ningún resultado cambia. Idempotente.
CREATE INDEX IF NOT EXISTS idx_iws_sale ON imported_workday_sales (sale_id);
