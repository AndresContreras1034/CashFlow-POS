-- F1-03: sales_void_consistency_chk se creó NOT VALID (021). Si el histórico
-- ya cumple la regla, se valida y queda garantizada para todas las filas.
-- Si alguna venta antigua no la cumple, NO se valida (la aplicación debe
-- seguir arrancando): queda un aviso en el log de PostgreSQL y la regla sigue
-- aplicándose a las ventas nuevas y modificadas, como hasta ahora.
DO $$
DECLARE
    inconsistent BIGINT;
BEGIN
    SELECT COUNT(*) INTO inconsistent
    FROM sales
    WHERE NOT (
        (status = 'completed' AND voided_at IS NULL AND void_reason IS NULL AND voided_by IS NULL)
        OR (status <> 'completed' AND voided_at IS NOT NULL AND voided_by IS NOT NULL
            AND void_reason IS NOT NULL AND btrim(void_reason) <> ''
            AND char_length(void_reason) <= 200)
    );
    IF inconsistent = 0 THEN
        ALTER TABLE sales VALIDATE CONSTRAINT sales_void_consistency_chk;
    ELSE
        RAISE WARNING 'sales_void_consistency_chk sigue sin validar: % venta(s) antiguas no cumplen la regla', inconsistent;
    END IF;
END $$;
