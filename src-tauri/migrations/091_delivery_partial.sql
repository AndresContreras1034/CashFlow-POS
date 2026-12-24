-- QOE-10 (entregador): entrega parcial. Solo se REGISTRA: no toca ventas, stock, fiados ni caja.
-- `partial_items`: [{lineId, name, ordered_milli, delivered_milli}] con lo pedido al importar
-- (editar la venta después no cambia el registro). Aditivo: filas viejas quedan en `partial = FALSE`.
ALTER TABLE delivery_results
    ADD COLUMN IF NOT EXISTS partial       BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS partial_items JSONB;
