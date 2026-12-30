-- Mercancía aceptada que NO vuelve al inventario (dañada o vencida).
ALTER TABLE seller_return_report_items ADD COLUMN discarded BOOLEAN NOT NULL DEFAULT FALSE;

-- Devolver mercancía fiada baja la deuda: `returned` es lo descontado por devoluciones.
-- `total` no se toca (la importación y las ediciones de venta lo usan).
ALTER TABLE fiados ADD COLUMN returned BIGINT NOT NULL DEFAULT 0 CHECK (returned >= 0);
ALTER TABLE sale_returns ADD COLUMN credit_applied BIGINT NOT NULL DEFAULT 0 CHECK (credit_applied >= 0);

CREATE OR REPLACE FUNCTION fiado_payments_guard() RETURNS trigger AS $$
DECLARE
    v_total BIGINT;
    v_status TEXT;
    v_paid BIGINT;
BEGIN
    IF NEW.status <> 'active' THEN
        RETURN NEW;
    END IF;
    SELECT total - returned, status INTO v_total, v_status FROM fiados WHERE id = NEW.fiado_id FOR UPDATE;
    IF v_status <> 'active' THEN
        RAISE EXCEPTION 'El fiado está anulado: no recibe abonos';
    END IF;
    SELECT COALESCE(SUM(amount), 0) INTO v_paid FROM fiado_payments
     WHERE fiado_id = NEW.fiado_id AND status = 'active' AND id IS DISTINCT FROM NEW.id;
    IF v_paid + NEW.amount > v_total THEN
        RAISE EXCEPTION 'El abono supera el saldo del fiado';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
