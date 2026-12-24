# Fixtures del ENTREGADOR (QOE-10) — ESCRITOS A MANO

**NO vienen del PC real** (el PC real ya publicó los suyos en `../pc-a-movil/agenda-deliveryDetail-*.json` y `workday-partial-results.json`, que se prueban en `src/test/crossContract.delivery.test.ts`; estos se conservan porque `utils/deliveryDetail.test.ts` los usa para los casos DEGRADADOS que el PC nunca publica: campos rotos, PC viejo, fracciones raras). Los escribió el agente del celular siguiendo `DISENO-ENTREGADOR-CONTRATO-2026-12-23.md`
(§3 y §4), sin que el PC publique `deliveryDetail`. Cuando el PC enciende la capacidad (paso D1/D2/D9), hay que
regenerarlos desde el PC (`CROSS_FIXTURES_OUT`) y comparar con estos: si difieren, manda el PC y se corrige el parser.

| Archivo | Qué es |
|---|---|
| `agenda-deliveryDetail-on.json` | agenda con `capabilities.deliveryDetail:1` y entregas con renglones, teléfono, dirección, coordenadas (una con fracción, una truncada) |
| `agenda-old.json` | agenda de un PC viejo (sin `capabilities` ni campos nuevos) |
| `agenda-campos-rotos.json` | campos nuevos dañados a propósito: nada de esto debe tumbar la agenda |
| `jornada-parcial.json` | el `deliveryResults[]` que el celular emite para un parcial (contrato §4) |
