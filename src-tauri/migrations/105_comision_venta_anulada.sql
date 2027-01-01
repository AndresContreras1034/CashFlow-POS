-- Anular una venta de un período ya liquidado no reescribe la liquidación: la comisión que ya se pagó
-- por ella se descuenta en el siguiente período que se cierre (como los ajustes de 080 y 100).
CREATE TABLE payroll_void_adjustments (
    id                   BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    worker_id            TEXT        NOT NULL REFERENCES field_workers(id) ON DELETE RESTRICT,
    sale_id              INT         NOT NULL REFERENCES sales(id) ON DELETE RESTRICT,
    source_settlement_id BIGINT      NOT NULL REFERENCES payroll_settlements(id) ON DELETE RESTRICT,
    delta                BIGINT      NOT NULL CHECK (delta < 0),
    applied_on           DATE        NOT NULL,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    settlement_id        BIGINT      REFERENCES payroll_settlements(id) ON DELETE RESTRICT,
    CONSTRAINT uq_pva_sale UNIQUE (sale_id, worker_id)
);
CREATE INDEX idx_pva_pending_worker ON payroll_void_adjustments (worker_id, applied_on) WHERE settlement_id IS NULL;
CREATE INDEX idx_pva_settlement ON payroll_void_adjustments (settlement_id) WHERE settlement_id IS NOT NULL;

CREATE FUNCTION payroll_void_adjustments_guard() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'Un ajuste por venta anulada no se puede borrar';
    END IF;
    IF OLD.settlement_id IS NOT NULL THEN
        RAISE EXCEPTION 'Un ajuste ya liquidado no se puede modificar';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_payroll_void_adjustments_guard
    BEFORE UPDATE OR DELETE ON payroll_void_adjustments
    FOR EACH ROW EXECUTE FUNCTION payroll_void_adjustments_guard();
