-- Settings validates time zones on save; avoid rescanning pg_timezone_names
-- from a helper used multiple times per row by debt_overview.
CREATE OR REPLACE FUNCTION debt_today()
RETURNS DATE
LANGUAGE sql STABLE AS $$
    SELECT (NOW() AT TIME ZONE COALESCE(
        (SELECT timezone FROM app_settings WHERE id = 1),
        'UTC'
    ))::DATE
$$;
