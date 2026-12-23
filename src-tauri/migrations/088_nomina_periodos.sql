-- ============================================================
-- MIGRACIÓN 088: Nómina por períodos configurables, comisión sobre fiado y reserva para anticipos
-- ============================================================
-- Aditiva y re-ejecutable (IF NOT EXISTS / bloques DO). No reescribe ninguna liquidación cerrada:
-- las existentes quedan con ciclo 'calendar', 0 de comisión sobre fiado y 0 de reserva.
--
-- NOM-6  Ciclo de corte. `calendar` (por defecto) = comportamiento de siempre.
--        `every_n_days`: ciclos de N días (1..31) anclados a `cycle_anchor`.
--        `pay_day`: el período termina EN el día D (1..28, inclusive) y empieza el día D+1 del mes anterior.
--        Lo menos invasivo para `period_kind`: NO se amplía su CHECK. Una liquidación de ciclo
--        personalizado guarda en `period_kind` el tipo nominal de `payroll_settings.period_kind`
--        (semanal/quincenal/mensual, con el que se prorratea el sueldo) y en `cycle_mode` el modo real.
-- NOM-8  `commission_on_credit`: parte de la comisión que corresponde a fiado pendiente (informativa:
--        el negocio absorbe el fiado impago, no se descuenta a la persona). Foto inmutable.
-- NOM-9  `advance_reserve_bps` por perfil; `advance_reserve` se guarda al cerrar (inmutable).

ALTER TABLE payroll_settings
    ADD COLUMN IF NOT EXISTS cycle_mode TEXT NOT NULL DEFAULT 'calendar',
    ADD COLUMN IF NOT EXISTS cycle_days INT,
    ADD COLUMN IF NOT EXISTS cycle_anchor DATE,
    ADD COLUMN IF NOT EXISTS cycle_pay_day INT;

ALTER TABLE payroll_profiles
    ADD COLUMN IF NOT EXISTS advance_reserve_bps INT NOT NULL DEFAULT 0;

ALTER TABLE payroll_settlements
    ADD COLUMN IF NOT EXISTS cycle_mode TEXT NOT NULL DEFAULT 'calendar',
    ADD COLUMN IF NOT EXISTS commission_on_credit BIGINT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS advance_reserve_bps INT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS advance_reserve BIGINT NOT NULL DEFAULT 0;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_payroll_settings_cycle') THEN
        ALTER TABLE payroll_settings ADD CONSTRAINT ck_payroll_settings_cycle CHECK (
            cycle_mode IN ('calendar', 'every_n_days', 'pay_day')
            AND (cycle_days IS NULL OR cycle_days BETWEEN 1 AND 31)
            AND (cycle_pay_day IS NULL OR cycle_pay_day BETWEEN 1 AND 28)
            AND (cycle_mode <> 'every_n_days' OR (cycle_days IS NOT NULL AND cycle_anchor IS NOT NULL))
            AND (cycle_mode <> 'pay_day' OR cycle_pay_day IS NOT NULL));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_payroll_profiles_reserve') THEN
        ALTER TABLE payroll_profiles ADD CONSTRAINT ck_payroll_profiles_reserve
            CHECK (advance_reserve_bps BETWEEN 0 AND 10000);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_payroll_settlements_088') THEN
        ALTER TABLE payroll_settlements ADD CONSTRAINT ck_payroll_settlements_088 CHECK (
            cycle_mode IN ('calendar', 'every_n_days', 'pay_day')
            AND advance_reserve_bps BETWEEN 0 AND 10000
            AND advance_reserve BETWEEN 0 AND total_pay
            AND commission_on_credit BETWEEN 0 AND commission_amount);
    END IF;
END $$;

-- La foto nueva también es inmutable (se añade a la guarda de 080).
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
        NEW.edit_adjustments_total, NEW.edit_adjustments,
        NEW.cycle_mode, NEW.commission_on_credit, NEW.advance_reserve_bps, NEW.advance_reserve)
       IS DISTINCT FROM
       (OLD.id, OLD.worker_id, OLD.worker_name, OLD.period_kind, OLD.period_start, OLD.period_end,
        OLD.currency_decimals, OLD.base_salary, OLD.salary_period, OLD.proration_num, OLD.proration_den,
        OLD.base_amount, OLD.sales_count, OLD.sales_total, OLD.returns_total, OLD.commission_base,
        OLD.receives_commission, OLD.commission_basis, OLD.commission_bps, OLD.commission_amount, OLD.total_pay, OLD.formula,
        OLD.warnings, OLD.closed_by, OLD.closed_at, OLD.proration_method, OLD.proration_config,
        OLD.edit_adjustments_total, OLD.edit_adjustments,
        OLD.cycle_mode, OLD.commission_on_credit, OLD.advance_reserve_bps, OLD.advance_reserve) THEN
        RAISE EXCEPTION 'Una liquidación cerrada no se puede modificar';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
