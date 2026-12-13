-- ============================================================
-- MIGRACIÓN 041: la zona horaria guardada siempre es válida
-- ============================================================
-- La 039 quitó de debt_today() el respaldo a UTC para no recorrer
-- pg_timezone_names en cada fila. Desde entonces, una zona inválida en
-- app_settings (edición manual, backup antiguo) rompe todo el módulo de
-- deudas. En lugar de volver a pagar ese costo en cada consulta, la base
-- rechaza la zona inválida al guardarla, con la misma prueba que usa
-- Ajustes (settings::repository::timezone_exists).

-- 1. Corregir lo que ya esté mal: vuelve al valor por defecto de la columna.
DO $$
DECLARE
    row_id INTEGER;
    zone   TEXT;
BEGIN
    FOR row_id, zone IN SELECT id, timezone FROM app_settings LOOP
        BEGIN
            PERFORM NOW() AT TIME ZONE zone;
        EXCEPTION WHEN invalid_parameter_value THEN
            RAISE WARNING 'app_settings %: zona horaria "%" no reconocida, se cambia a America/Bogota', row_id, zone;
            UPDATE app_settings SET timezone = 'America/Bogota' WHERE id = row_id;
        END;
    END LOOP;
END $$;

-- 2. Impedir que vuelva a pasar.
CREATE OR REPLACE FUNCTION enforce_valid_timezone()
RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
    PERFORM NOW() AT TIME ZONE NEW.timezone;
    RETURN NEW;
EXCEPTION WHEN invalid_parameter_value THEN
    RAISE EXCEPTION 'Zona horaria no reconocida: %', NEW.timezone
        USING ERRCODE = 'invalid_parameter_value';
END;
$$;

CREATE TRIGGER trg_app_settings_valid_timezone
    BEFORE INSERT OR UPDATE OF timezone ON app_settings
    FOR EACH ROW EXECUTE FUNCTION enforce_valid_timezone();
