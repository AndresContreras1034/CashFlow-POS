-- Reversa de demo-equipo-solo10.sql: reactiva exactamente los productos desactivados y re-vincula los 5 celulares
-- (misma clave publica y huella que demo-equipo/celulares-de-prueba.json). Idempotente.
BEGIN;
UPDATE products SET is_active = TRUE
 WHERE id IN (SELECT product_id FROM demo_desactivados) AND NOT is_active;
DROP TABLE IF EXISTS demo_desactivados;
INSERT INTO workday_devices (device_id, public_key, fingerprint, label, paired_by) VALUES
 ('movil-andrea.demo','fcc224908d0acccfcafb14d400b2355e22f3b69b86070912ebebd748a5b38a13','BC19-4224-E855-FC71','Celular de prueba (demo) - Andrea Moreno Pinzón','demo'),
 ('movil-brayan.demo','e86d09bd250c645d5f16f588dde142a8ebd93c68b8d248d136ac60bcc94c040a','D373-F866-73D0-6E4A','Celular de prueba (demo) - Brayan Cifuentes Rojas','demo'),
 ('movil-camila.demo','32332c6ad0301be8042de58ddc65216f8cc82c899c11acc965f32eba3f2ce899','3A08-D405-6AB7-D1BD','Celular de prueba (demo) - Camila Suárez Vargas','demo'),
 ('movil-diego.demo','5b6c4bcfbde0e0abc4982d710e77e9afe0044026dd078b2dd3e27f7ad00d8397','88B1-2D81-EFDE-721D','Celular de prueba (demo) - Diego Bernal Ortiz','demo'),
 ('movil-erika.demo','d08df0f0b3f3ec8c0075cc0581a7a3609bd37c2bc38ca03382795db82de27e80','18FF-1ED5-5E33-0B50','Celular de prueba (demo) - Erika Quintero Mejía','demo')
ON CONFLICT (device_id) DO UPDATE SET public_key = EXCLUDED.public_key, fingerprint = EXCLUDED.fingerprint,
  label = EXCLUDED.label, paired_by = EXCLUDED.paired_by, paired_at = NOW(), revoked_by = NULL, revoked_at = NULL;
COMMIT;
