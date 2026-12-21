-- Este cliente vende sin existencias: el stock negativo queda habilitado por defecto.
-- Solo cambia el valor por defecto de las variantes nuevas; las existentes no se tocan.
ALTER TABLE product_variants ALTER COLUMN allow_negative SET DEFAULT TRUE;
