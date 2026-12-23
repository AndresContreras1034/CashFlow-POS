-- ============================================================
-- MIGRACIÓN 073: Validación de devoluciones declaradas por el vendedor
-- ============================================================
-- El vendedor DECLARA la devolución (informe, migración 067). El stock solo
-- vuelve al inventario del PC cuando el administrador la VALIDA: acepta,
-- rechaza o ajusta cantidades, siempre con auditoría.
--
-- Solo agrega columnas con valor por defecto y nulas (sin reescribir las
-- tablas). Los informes ya atendidos o descartados quedan como 'legacy' (flujo
-- anterior, no se vuelven a validar); los que seguían pendientes pasan a 'por_validar'.

ALTER TABLE seller_return_reports
    ADD COLUMN validation_status VARCHAR(12) NOT NULL DEFAULT 'legacy',
    ADD COLUMN validated_by      VARCHAR(100),
    ADD COLUMN validated_at      TIMESTAMPTZ,
    ADD COLUMN validation_note   VARCHAR(500),
    ADD COLUMN stock_applied     BOOLEAN NOT NULL DEFAULT FALSE;

-- Los informes nuevos nacen por validar.
ALTER TABLE seller_return_reports ALTER COLUMN validation_status SET DEFAULT 'por_validar';

-- Los que seguían pendientes sí deben pasar por la validación.
UPDATE seller_return_reports SET validation_status = 'por_validar' WHERE status = 'pendiente';

ALTER TABLE seller_return_reports
    ADD CONSTRAINT ck_seller_return_reports_validation
        CHECK (validation_status IN ('legacy', 'por_validar', 'accepted', 'rejected', 'adjusted')),
    ADD CONSTRAINT ck_seller_return_reports_validated
        CHECK (validation_status = 'legacy'
               OR (validation_status = 'por_validar') = (validated_at IS NULL));

CREATE INDEX idx_seller_return_reports_validation
    ON seller_return_reports (validation_status, report_date DESC);

-- variant_id/units_per: a qué producto del PC corresponde la línea (por código
-- de barras, SKU, presentación o nombre); NULL = sin equivalencia.
-- accepted_qty: unidades declaradas que el administrador aceptó (NULL = sin validar).
ALTER TABLE seller_return_report_items
    ADD COLUMN variant_id   INT REFERENCES product_variants(id) ON DELETE RESTRICT,
    ADD COLUMN units_per    INT NOT NULL DEFAULT 1,
    ADD COLUMN accepted_qty INT,
    ADD CONSTRAINT ck_seller_return_report_items_units CHECK (units_per > 0),
    ADD CONSTRAINT ck_seller_return_report_items_accepted
        CHECK (accepted_qty IS NULL OR (accepted_qty >= 0 AND accepted_qty <= quantity));
