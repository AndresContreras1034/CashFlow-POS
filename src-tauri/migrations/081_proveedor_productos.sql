-- ============================================================
-- MIGRACIÓN 081: Proveedor ↔ producto (U-02 / U-03)
-- ============================================================
-- El vínculo YA existe desde la 032 (`supplier_variants`: clave única (proveedor, variante),
-- costo habitual opcional `last_cost`, varios proveedores por producto). Esta migración NO
-- crea otra tabla ni toca ninguna compra: solo deja el vínculo listo para que el servidor
-- EXIJA que una compra use únicamente productos vinculados al proveedor.
--
-- Qué hace (aditiva, re-ejecutable, no modifica compras ni stock ni costos):
--   1. Rellena los vínculos de lo que el proveedor ya nos facturó (compras confirmadas):
--      sin esto, un proveedor con historial quedaría bloqueado al activarse la regla en
--      productos que sí le compramos (p. ej. líneas en bonificación, que no vinculaban).
--      `last_cost` = costo por unidad de su última compra confirmada con importe > 0
--      (NULL si solo fueron bonificaciones). Los vínculos que ya existían no se tocan.
--   2. Índice de búsqueda por SKU sin distinguir mayúsculas, que usa la importación de
--      proveedores (columna `producto_codigo`) y evita recorrer toda la tabla.

INSERT INTO supplier_variants (supplier_id, variant_id, last_cost, last_purchase_at, created_by)
SELECT sp.supplier_id,
       i.variant_id,
       (SELECT i2.unit_cost
          FROM supplier_purchase_items i2
          JOIN supplier_purchases sp2 ON sp2.id = i2.purchase_id
         WHERE sp2.supplier_id = sp.supplier_id
           AND i2.variant_id = i.variant_id
           AND sp2.status = 'confirmed'
           AND i2.line_total > 0
         ORDER BY sp2.purchased_on DESC, sp2.id DESC
         LIMIT 1),
       MAX(sp.created_at),
       'migracion-081'
FROM supplier_purchase_items i
JOIN supplier_purchases sp ON sp.id = i.purchase_id
WHERE sp.status = 'confirmed'
GROUP BY sp.supplier_id, i.variant_id
ON CONFLICT (supplier_id, variant_id) DO NOTHING;

CREATE INDEX IF NOT EXISTS idx_variants_sku_lower
    ON product_variants (lower(btrim(sku)))
    WHERE sku IS NOT NULL;
