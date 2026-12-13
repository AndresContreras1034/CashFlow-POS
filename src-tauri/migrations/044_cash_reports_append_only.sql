-- XZ-01: el informe Z de un turno cerrado no se puede cambiar ni borrar,
-- igual que la auditoría (012). Solo se agregan informes nuevos.
CREATE OR REPLACE FUNCTION prevent_cash_session_reports_modification()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'cash_session_reports es append-only: % no está permitido', TG_OP
        USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_cash_session_reports_no_update_delete
    BEFORE UPDATE OR DELETE ON cash_session_reports
    FOR EACH ROW EXECUTE FUNCTION prevent_cash_session_reports_modification();

CREATE TRIGGER trg_cash_session_reports_no_truncate
    BEFORE TRUNCATE ON cash_session_reports
    FOR EACH STATEMENT EXECUTE FUNCTION prevent_cash_session_reports_modification();
