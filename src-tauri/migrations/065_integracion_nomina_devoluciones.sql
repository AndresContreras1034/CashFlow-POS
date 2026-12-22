-- ============================================================
-- MIGRACIÓN 065: integración de devoluciones con rutas/entregadores y
-- prorrateo ajustable del pago al personal
-- ============================================================
-- 1) Devoluciones: `route_id` y `deliverer_id` nacieron como UUID sin llave
--    foránea (063) porque las rutas aún no existían. Las rutas y los
--    entregadores (061) usan id entero, así que las columnas pasan a INT y
--    se ligan con llaves foráneas.
--    Hasta hoy la pantalla no podía elegir ruta ni entregador (las listas
--    estaban vacías), por lo que no puede existir un valor real que perder;
--    si hubiera alguno (un UUID suelto escrito a mano) no puede mapearse a un
--    id entero y queda en NULL (el nombre del entregador, `deliverer_name`,
--    se conserva).
-- 2) Pago al personal: el prorrateo se configura (días por tipo de período y
--    método) y cada liquidación guarda la configuración que usó.
-- 3) Nunca habrá IVA en la app: la base de la comisión es siempre el total.

DROP INDEX IF EXISTS idx_sale_returns_route;
DROP INDEX IF EXISTS idx_sale_returns_deliverer_date;

ALTER TABLE sale_returns
    ALTER COLUMN route_id TYPE INT USING NULL,
    ALTER COLUMN deliverer_id TYPE INT USING NULL;

CREATE INDEX idx_sale_returns_route ON sale_returns (route_id) WHERE route_id IS NOT NULL;
CREATE INDEX idx_sale_returns_deliverer_date
    ON sale_returns (deliverer_id, return_date) WHERE deliverer_id IS NOT NULL;

ALTER TABLE sale_returns
    ADD CONSTRAINT fk_sale_returns_route
        FOREIGN KEY (route_id) REFERENCES delivery_routes (id) ON DELETE RESTRICT NOT VALID,
    ADD CONSTRAINT fk_sale_returns_deliverer
        FOREIGN KEY (deliverer_id) REFERENCES delivery_drivers (id) ON DELETE RESTRICT NOT VALID;
-- Todas las filas existentes quedaron en NULL: validar es seguro y no bloquea escrituras.
ALTER TABLE sale_returns VALIDATE CONSTRAINT fk_sale_returns_route;
ALTER TABLE sale_returns VALIDATE CONSTRAINT fk_sale_returns_deliverer;

-- Prorrateo ajustable. 'commercial': días fijos por tipo de período (por defecto
-- 7/15/30). 'calendar': días reales del calendario del período pagado.
ALTER TABLE payroll_settings
    ADD COLUMN proration_method TEXT NOT NULL DEFAULT 'commercial'
        CHECK (proration_method IN ('commercial', 'calendar')),
    ADD COLUMN days_weekly   INT NOT NULL DEFAULT 7  CHECK (days_weekly   BETWEEN 1 AND 366),
    ADD COLUMN days_biweekly INT NOT NULL DEFAULT 15 CHECK (days_biweekly BETWEEN 1 AND 366),
    ADD COLUMN days_monthly  INT NOT NULL DEFAULT 30 CHECK (days_monthly  BETWEEN 1 AND 366);

-- Sin IVA: la comisión se calcula siempre sobre el total de las ventas.
UPDATE payroll_settings SET commission_basis = 'total';

-- Configuración usada al cerrar (las liquidaciones anteriores usaron 7/15/30 comerciales).
ALTER TABLE payroll_settlements
    ADD COLUMN proration_method TEXT NOT NULL DEFAULT 'commercial'
        CHECK (proration_method IN ('commercial', 'calendar')),
    ADD COLUMN proration_config JSONB NOT NULL
        DEFAULT '{"method":"commercial","weekly":7,"biweekly":15,"monthly":30}'::JSONB;

CREATE OR REPLACE FUNCTION payroll_settlements_guard() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'Una liquidación cerrada no se puede borrar';
    END IF;
    IF OLD.paid_on IS NOT NULL THEN
        RAISE EXCEPTION 'Una liquidación pagada no se puede modificar';
    END IF;
    IF (NEW.id, NEW.worker_id, NEW.worker_name, NEW.period_kind, NEW.period_start, NEW.period_end,
        NEW.currency_decimals, NEW.base_salary, NEW.salary_period, NEW.proration_num, NEW.proration_den,
        NEW.base_amount, NEW.sales_count, NEW.sales_total, NEW.returns_total, NEW.commission_base,
        NEW.receives_commission, NEW.commission_basis, NEW.commission_bps, NEW.commission_amount, NEW.total_pay, NEW.formula,
        NEW.warnings, NEW.closed_by, NEW.closed_at, NEW.proration_method, NEW.proration_config)
       IS DISTINCT FROM
       (OLD.id, OLD.worker_id, OLD.worker_name, OLD.period_kind, OLD.period_start, OLD.period_end,
        OLD.currency_decimals, OLD.base_salary, OLD.salary_period, OLD.proration_num, OLD.proration_den,
        OLD.base_amount, OLD.sales_count, OLD.sales_total, OLD.returns_total, OLD.commission_base,
        OLD.receives_commission, OLD.commission_basis, OLD.commission_bps, OLD.commission_amount, OLD.total_pay, OLD.formula,
        OLD.warnings, OLD.closed_by, OLD.closed_at, OLD.proration_method, OLD.proration_config) THEN
        RAISE EXCEPTION 'Una liquidación cerrada no se puede modificar';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
