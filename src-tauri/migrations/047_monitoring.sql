-- Monitoreo: informe técnico diario al soporte (ver docs/MONITOREO.md).
-- Encendido por defecto; el administrador de la tienda lo puede apagar.
-- No incluye ventas, clientes, usuarios ni textos de errores.
ALTER TABLE app_settings
    ADD COLUMN monitoring_enabled BOOLEAN NOT NULL DEFAULT TRUE;
