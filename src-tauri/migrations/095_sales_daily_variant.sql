-- PERF-04 (2.ª etapa): totales por día y variante para «Más vendidos» y «Ventas por categoría».
-- Igual que 094: el resumen no es fuente de verdad; se recalcula desde las ventas (reports/summary.rs)
-- cuando el día está marcado sucio. `profit` va SIN redondear (NUMERIC) para que la suma de varios
-- días redondee una sola vez, igual que el cálculo directo.
CREATE TABLE IF NOT EXISTS sales_daily_variant (
    day            DATE    NOT NULL,
    variant_id     INT     NOT NULL,
    units_milli    BIGINT  NOT NULL,
    gross_revenue  BIGINT  NOT NULL,
    revenue        BIGINT  NOT NULL,
    profit         NUMERIC NOT NULL,
    costed_revenue BIGINT  NOT NULL,
    uncosted_milli BIGINT  NOT NULL,
    PRIMARY KEY (day, variant_id)
);
CREATE INDEX IF NOT EXISTS idx_sales_daily_variant_variant ON sales_daily_variant (variant_id, day);

-- Los días ya resumidos con 094 no tienen estas filas: todo vuelve a quedar pendiente de recalcular.
INSERT INTO sales_daily_dirty (day, stamp)
SELECT d, nextval('sales_summary_stamp')
  FROM (SELECT DISTINCT (created_at AT TIME ZONE sales_summary_tz())::DATE AS d FROM sales) x
ON CONFLICT (day) DO UPDATE SET stamp = EXCLUDED.stamp;
