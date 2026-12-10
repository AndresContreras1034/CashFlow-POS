-- Una zona horaria inválida (por ejemplo, de una base restaurada o editada a
-- mano) rompía Deudas y Reportes. Se corrige al escribirla, así debt_today()
-- sigue siendo barata.
CREATE OR REPLACE FUNCTION app_settings_guard_timezone()
RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
    BEGIN
        PERFORM NOW() AT TIME ZONE NEW.timezone;
    EXCEPTION WHEN invalid_parameter_value THEN
        NEW.timezone := 'UTC';
    END;
    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_app_settings_timezone
    BEFORE INSERT OR UPDATE OF timezone ON app_settings
    FOR EACH ROW EXECUTE FUNCTION app_settings_guard_timezone();

UPDATE app_settings SET timezone = timezone;
