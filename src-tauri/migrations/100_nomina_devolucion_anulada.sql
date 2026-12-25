-- ============================================================
-- MIGRACIÓN 100: Nómina — reponer lo descontado por una devolución anulada (H2)
-- ============================================================
-- Una devolución resta de la base de comisión del período en que se registra. Si ese
-- período ya se liquidó y después se anula la devolución, la liquidación NO se reescribe:
-- lo que se descontó de más queda aquí y entra a la base de comisión del primer período
-- del mismo vendedor que se cierre después (igual que los ajustes por edición, 080).
--
--   delta                = lo que la devolución bajó DE VERDAD la base de esa liquidación. Puede
--                          ser menos que su valor: la base nunca baja de 0.
--   source_settlement_id = liquidación que la había descontado.
--   settlement_id        = liquidación que la repuso (NULL = pendiente).
-- Solo agrega. No recalcula devoluciones anuladas antes de esta versión.

CREATE TABLE payroll_return_adjustments (
    id                   BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    worker_id            TEXT        NOT NULL REFERENCES field_workers(id) ON DELETE RESTRICT,
    return_id            BIGINT      NOT NULL REFERENCES sale_returns(id) ON DELETE RESTRICT,
    sale_id              INT         NOT NULL REFERENCES sales(id) ON DELETE RESTRICT,
    source_settlement_id BIGINT      NOT NULL REFERENCES payroll_settlements(id) ON DELETE RESTRICT,
    return_value         BIGINT      NOT NULL,
    delta                BIGINT      NOT NULL,
    applied_on           DATE        NOT NULL,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    settlement_id        BIGINT      REFERENCES payroll_settlements(id) ON DELETE RESTRICT,
    CONSTRAINT uq_pra_return UNIQUE (return_id, worker_id),
    CONSTRAINT ck_pra_delta CHECK (delta BETWEEN 0 AND return_value)
);

CREATE INDEX idx_pra_pending_worker
    ON payroll_return_adjustments (worker_id, applied_on) WHERE settlement_id IS NULL;
CREATE INDEX idx_pra_settlement
    ON payroll_return_adjustments (settlement_id) WHERE settlement_id IS NOT NULL;
CREATE INDEX idx_pra_source ON payroll_return_adjustments (source_settlement_id);

-- Una vez liquidado, el ajuste no cambia ni se borra.
CREATE FUNCTION payroll_return_adjustments_guard() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'Un ajuste por devolución anulada no se puede borrar';
    END IF;
    IF OLD.settlement_id IS NOT NULL THEN
        RAISE EXCEPTION 'Un ajuste ya liquidado no se puede modificar';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_payroll_return_adjustments_guard
    BEFORE UPDATE OR DELETE ON payroll_return_adjustments
    FOR EACH ROW EXECUTE FUNCTION payroll_return_adjustments_guard();
