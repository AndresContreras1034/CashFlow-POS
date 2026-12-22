-- ============================================================
-- MIGRACIÓN 061: índice que cubre la lectura de líneas de venta de los reportes
-- ============================================================
-- «Ventas por categoría» y «Productos más vendidos» recorren todas las líneas del
-- período ordenadas por venta. Con este índice PostgreSQL las lee ya ordenadas y sin
-- tocar la tabla (solo índice), en vez de leer la tabla y ordenar. No cambia ningún
-- resultado: es solo un camino de lectura distinto.
--
-- Costo medido (114.000 ventas, 456.000 líneas): ~2 s en crearse y ~20 MB de disco.
-- Mientras se crea no se pueden insertar líneas de venta; la migración corre al abrir
-- la app, antes de poder vender, así que no hay quien espere. Se podría crear con
-- CREATE INDEX CONCURRENTLY, pero eso obliga a salir de la transacción de la migración
-- y deja un índice inválido si se interrumpe; para este tamaño no vale la pena.
--
-- Deshacer (no hace falta, solo si se quisiera quitar):
--   DROP INDEX idx_sale_items_report_cover;

CREATE INDEX IF NOT EXISTS idx_sale_items_report_cover
    ON sale_items (sale_id, id)
    INCLUDE (variant_id, quantity, unit_cost, subtotal);
