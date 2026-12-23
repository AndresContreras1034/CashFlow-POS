-- ============================================================
-- MIGRACIÓN 080: Nómina — ajuste por edición de ventas de períodos ya liquidados (P4b)
-- ============================================================
-- Solo aditiva y re-ejecutable. La liquidación cerrada NUNCA se reescribe: la diferencia
-- que deja una edición aplicada sobre una venta de un período ya liquidado se guarda aquí
-- y se suma (positiva o negativa) a la base de comisión del PRIMER período del mismo
-- vendedor que se cierre después. Una fila por venta mientras no esté liquidada: una
-- edición nueva de la misma venta REEMPLAZA (no duplica) el ajuste pendiente.
--
--   delta       = total de la venta hoy − total que ya cobró/liquidó el vendedor (centésimas).
--   history     = [{edit_row_id, edit_id, revision, base_delta, at}] de lo que compone el delta
--                 (idempotencia: una edición ya incluida no vuelve a sumarse).
--   applied_on  = día (zona del negocio) en que se registró; el ajuste entra al período
--                 que contiene ese día o, si ese período no se cerró, al siguiente que se cierre.
--   settlement_id = liquidación que lo incluyó (NULL = pendiente).

CREATE TABLE IF NOT EXISTS payroll_edit_adjustments (
    id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    worker_id     TEXT        NOT NULL REFERENCES field_workers(id) ON DELETE RESTRICT,
    sale_id       INT         NOT NULL REFERENCES sales(id) ON DELETE RESTRICT,
    edit_row_id   BIGINT      NOT NULL REFERENCES mobile_sale_edits(id) ON DELETE RESTRICT,
    edit_id       VARCHAR(100) NOT NULL,
    revision      INT         NOT NULL,
    delta         BIGINT      NOT NULL,
    history       JSONB       NOT NULL DEFAULT '[]'::JSONB,
    applied_on    DATE        NOT NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    settlement_id BIGINT      REFERENCES payroll_settlements(id) ON DELETE RESTRICT
);

-- Un solo ajuste pendiente por venta (el reemplazo, no la suma de filas).
CREATE UNIQUE INDEX IF NOT EXISTS uq_pea_pending_sale
    ON payroll_edit_adjustments (sale_id) WHERE settlement_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_pea_pending_worker
    ON payroll_edit_adjustments (worker_id, applied_on) WHERE settlement_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_pea_settlement
    ON payroll_edit_adjustments (settlement_id) WHERE settlement_id IS NOT NULL;

-- Una vez liquidado, el ajuste no cambia ni se borra.
CREATE OR REPLACE FUNCTION payroll_edit_adjustments_guard() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'Un ajuste por edición no se puede borrar';
    END IF;
    IF OLD.settlement_id IS NOT NULL THEN
        RAISE EXCEPTION 'Un ajuste ya liquidado no se puede modificar';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_payroll_edit_adjustments_guard ON payroll_edit_adjustments;
CREATE TRIGGER trg_payroll_edit_adjustments_guard
    BEFORE UPDATE OR DELETE ON payroll_edit_adjustments
    FOR EACH ROW EXECUTE FUNCTION payroll_edit_adjustments_guard();

-- Foto del ajuste dentro de la liquidación (las anteriores quedan en 0 / []).
-- `commission_base` ya incluye este valor: base = max(0, ventas − devoluciones + ajustes).
ALTER TABLE payroll_settlements
    ADD COLUMN IF NOT EXISTS edit_adjustments_total BIGINT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS edit_adjustments       JSONB  NOT NULL DEFAULT '[]'::JSONB;

-- La foto también es inmutable (se añade a la guarda de 065).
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
        NEW.warnings, NEW.closed_by, NEW.closed_at, NEW.proration_method, NEW.proration_config,
        NEW.edit_adjustments_total, NEW.edit_adjustments)
       IS DISTINCT FROM
       (OLD.id, OLD.worker_id, OLD.worker_name, OLD.period_kind, OLD.period_start, OLD.period_end,
        OLD.currency_decimals, OLD.base_salary, OLD.salary_period, OLD.proration_num, OLD.proration_den,
        OLD.base_amount, OLD.sales_count, OLD.sales_total, OLD.returns_total, OLD.commission_base,
        OLD.receives_commission, OLD.commission_basis, OLD.commission_bps, OLD.commission_amount, OLD.total_pay, OLD.formula,
        OLD.warnings, OLD.closed_by, OLD.closed_at, OLD.proration_method, OLD.proration_config,
        OLD.edit_adjustments_total, OLD.edit_adjustments) THEN
        RAISE EXCEPTION 'Una liquidación cerrada no se puede modificar';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
