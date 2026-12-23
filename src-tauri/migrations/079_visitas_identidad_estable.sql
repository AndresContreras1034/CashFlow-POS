-- 079 · H-06: visitas duplicadas. Antes, la misma llegada a una tienda se guardaba otra vez por cada
-- jornada que la repetía (el `visit_id` llevaba el sello de cierre). Identidad estable de una visita:
-- el celular, la tienda y la hora de llegada. Solo toca `workday_visits`: nunca ventas ni importaciones.
-- Re-ejecutable: sin duplicados no cambia nada, y el índice se crea una sola vez.

-- 1) De cada grupo de copias se conserva la más antigua (primera jornada que la trajo; luego por id).
--    Los datos que a esa le falten (salida, motivo, notas) se completan con los de las copias.
WITH ranked AS (
    SELECT v.device_id, v.visit_id,
           ROW_NUMBER() OVER w AS rn,
           FIRST_VALUE(v.visit_id) OVER w AS keeper_id
    FROM workday_visits v
    JOIN workday_sales_imports i ON i.device_id = v.device_id AND i.export_id = v.export_id
    WINDOW w AS (PARTITION BY v.device_id, COALESCE(v.customer_id, 0), COALESCE(v.customer_name, ''), v.arrived_at
                 ORDER BY i.id, v.visit_id)
), extras AS (
    SELECT r.device_id, r.keeper_id,
           (array_agg(v.departed_at ORDER BY v.departed_at DESC NULLS LAST))[1] AS departed_at,
           (array_agg(v.no_sale_reason ORDER BY (v.no_sale_reason IS NULL), v.visit_id))[1] AS no_sale_reason,
           (array_agg(v.notes ORDER BY (v.notes IS NULL), v.visit_id))[1] AS notes
    FROM ranked r
    JOIN workday_visits v ON v.device_id = r.device_id AND v.visit_id = r.visit_id
    WHERE r.rn > 1
    GROUP BY r.device_id, r.keeper_id
), merged AS (
    UPDATE workday_visits k
       SET departed_at = COALESCE(k.departed_at, e.departed_at),
           no_sale_reason = COALESCE(k.no_sale_reason, e.no_sale_reason),
           notes = COALESCE(k.notes, e.notes)
      FROM extras e
     WHERE k.device_id = e.device_id AND k.visit_id = e.keeper_id
    RETURNING 1
)
DELETE FROM workday_visits v
 USING ranked r
 WHERE r.rn > 1 AND v.device_id = r.device_id AND v.visit_id = r.visit_id;

-- 2) Desde ahora la misma llegada no se puede guardar dos veces.
CREATE UNIQUE INDEX IF NOT EXISTS uq_workday_visits_identity
    ON workday_visits (device_id, COALESCE(customer_id, 0), COALESCE(customer_name, ''), arrived_at);
