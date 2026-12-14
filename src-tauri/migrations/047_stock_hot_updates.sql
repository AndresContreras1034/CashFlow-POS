-- El índice parcial sobre `stock` impedía las actualizaciones HOT: cada salida
-- de inventario escribía entradas nuevas en todos los índices de la variante.
-- Al importar una jornada grande (una sola transacción) esas versiones no se
-- pueden limpiar y cada venta costaba más que la anterior. Las consultas que
-- filtran por `stock > 0` recorren un catálogo pequeño y no lo necesitan.
DROP INDEX IF EXISTS idx_variants_stock_low;
