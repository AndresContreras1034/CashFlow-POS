-- La agenda y la lista de fiados buscan el fiado por la venta del celular.
CREATE INDEX IF NOT EXISTS idx_fiados_source_sale ON fiados (device_id, source_sale_id);
