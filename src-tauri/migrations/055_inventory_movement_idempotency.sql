-- ============================================================
-- MIGRACIÓN 055: Idempotencia en movimientos manuales de stock
-- ============================================================
-- Un doble clic o un reintento en una entrada/salida manual no debe
-- sumar o restar dos veces. El frontend manda una clave por operación;
-- si ya existe un movimiento con esa clave, no se vuelve a aplicar.

ALTER TABLE inventory_movements ADD COLUMN idempotency_key UUID;

CREATE UNIQUE INDEX uq_inventory_movements_idempotency_key
    ON inventory_movements (idempotency_key)
    WHERE idempotency_key IS NOT NULL;
