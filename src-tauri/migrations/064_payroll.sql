-- ============================================================
-- MIGRACIÓN 064: Pago al personal (sueldo base + comisión sobre ventas)
-- ============================================================
-- Aditiva: no cambia ninguna tabla existente.
-- Importes en centésimas de la moneda (como el resto del sistema).
-- Nada viene precargado: sin perfil, el sueldo es 0 y no hay comisión.

-- Reglas generales (una sola fila).
CREATE TABLE payroll_settings (
    id                    SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    -- Período de pago por defecto en pantalla.
    period_kind           TEXT NOT NULL DEFAULT 'monthly'
        CHECK (period_kind IN ('weekly', 'biweekly', 'monthly')),
    -- Comisión general en puntos básicos: 150 = 1,5 %. Una persona puede tener la suya.
    default_commission_bps INT NOT NULL DEFAULT 150
        CHECK (default_commission_bps BETWEEN 0 AND 10000),
    -- Sobre qué importe de cada venta se calcula la comisión:
    -- 'total' (lo cobrado, con IVA) o 'net_of_tax' (total menos IVA).
    commission_basis      TEXT NOT NULL DEFAULT 'total'
        CHECK (commission_basis IN ('total', 'net_of_tax')),
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO payroll_settings (id) VALUES (1);

-- Condiciones de cada persona del equipo (field_workers).
CREATE TABLE payroll_profiles (
    worker_id           TEXT PRIMARY KEY REFERENCES field_workers(id) ON DELETE RESTRICT,
    base_salary         BIGINT NOT NULL DEFAULT 0 CHECK (base_salary >= 0),
    -- Cada cuánto se entiende el sueldo escrito: semanal, quincenal o mensual.
    salary_period       TEXT NOT NULL DEFAULT 'monthly'
        CHECK (salary_period IN ('weekly', 'biweekly', 'monthly')),
    receives_commission BOOLEAN NOT NULL DEFAULT FALSE,
    -- NULL = usa la comisión general.
    commission_bps      INT CHECK (commission_bps IS NULL OR commission_bps BETWEEN 0 AND 10000),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Liquidaciones cerradas: foto inmutable de la fórmula y los porcentajes usados.
CREATE TABLE payroll_settlements (
    id                BIGSERIAL PRIMARY KEY,
    worker_id         TEXT NOT NULL REFERENCES field_workers(id) ON DELETE RESTRICT,
    worker_name       VARCHAR(100) NOT NULL,
    period_kind       TEXT NOT NULL CHECK (period_kind IN ('weekly', 'biweekly', 'monthly')),
    period_start      DATE NOT NULL,
    period_end        DATE NOT NULL,
    currency_decimals SMALLINT NOT NULL CHECK (currency_decimals IN (0, 2)),
    base_salary       BIGINT NOT NULL CHECK (base_salary >= 0),
    salary_period     TEXT NOT NULL CHECK (salary_period IN ('weekly', 'biweekly', 'monthly')),
    proration_num     INT NOT NULL CHECK (proration_num > 0),
    proration_den     INT NOT NULL CHECK (proration_den > 0),
    base_amount       BIGINT NOT NULL CHECK (base_amount >= 0),
    sales_count       BIGINT NOT NULL CHECK (sales_count >= 0),
    sales_total       BIGINT NOT NULL CHECK (sales_total >= 0),
    returns_total     BIGINT NOT NULL CHECK (returns_total >= 0),
    commission_base   BIGINT NOT NULL CHECK (commission_base >= 0),
    receives_commission BOOLEAN NOT NULL,
    commission_basis  TEXT NOT NULL CHECK (commission_basis IN ('total', 'net_of_tax')),
    commission_bps    INT NOT NULL CHECK (commission_bps BETWEEN 0 AND 10000),
    commission_amount BIGINT NOT NULL CHECK (commission_amount >= 0),
    total_pay         BIGINT NOT NULL CHECK (total_pay >= 0),
    formula           TEXT NOT NULL,
    -- Avisos de datos parciales vigentes al cerrar (texto para el reporte).
    warnings          JSONB NOT NULL DEFAULT '[]'::JSONB,
    closed_by         VARCHAR(100),
    closed_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    -- Pago: fecha en que se pagó, nota y cuándo se anotó.
    paid_on           DATE,
    paid_note         TEXT,
    paid_marked_at    TIMESTAMPTZ,
    CONSTRAINT ck_payroll_period CHECK (period_end >= period_start),
    CONSTRAINT ck_payroll_total CHECK (total_pay = base_amount + commission_amount),
    CONSTRAINT ck_payroll_paid CHECK (paid_note IS NULL OR paid_on IS NOT NULL),
    -- Una persona, un período: cerrar dos veces no duplica.
    CONSTRAINT uq_payroll_worker_period UNIQUE (worker_id, period_start, period_end)
);

CREATE INDEX idx_payroll_settlements_period ON payroll_settlements (period_start DESC, worker_id);

-- Inmutable: solo se puede anotar el pago (una vez) y nada se borra.
CREATE FUNCTION payroll_settlements_guard() RETURNS trigger AS $$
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
        NEW.warnings, NEW.closed_by, NEW.closed_at)
       IS DISTINCT FROM
       (OLD.id, OLD.worker_id, OLD.worker_name, OLD.period_kind, OLD.period_start, OLD.period_end,
        OLD.currency_decimals, OLD.base_salary, OLD.salary_period, OLD.proration_num, OLD.proration_den,
        OLD.base_amount, OLD.sales_count, OLD.sales_total, OLD.returns_total, OLD.commission_base,
        OLD.receives_commission, OLD.commission_basis, OLD.commission_bps, OLD.commission_amount, OLD.total_pay, OLD.formula,
        OLD.warnings, OLD.closed_by, OLD.closed_at) THEN
        RAISE EXCEPTION 'Una liquidación cerrada no se puede modificar';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_payroll_settlements_guard
    BEFORE UPDATE OR DELETE ON payroll_settlements
    FOR EACH ROW EXECUTE FUNCTION payroll_settlements_guard();
