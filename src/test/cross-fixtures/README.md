# Fixtures del contrato cruzado celular ↔ PC (M5)

Solo claves de PRUEBA: la semilla `[7; 32]` (la del vector de `workday_signing.rs`); nunca claves reales.

| Carpeta | Quién la genera | Quién la lee |
|---|---|---|
| `movil-a-pc/` | `src/test/crossContract.generate.test.ts` (código real del celular: SQLite real, `closeWorkday`, firmado) | PC: `src-tauri/tests/cross_contract_phone.rs` y `src/utils/workday.cross.test.ts` (copia en `src-tauri/tests/data/cross/`) |
| `movil-a-pc-apk-anterior/` | el mismo generador ANTES de las correcciones de M5 (D-01/D-02): textos con «<» y cantidades > 10 000 | PC (copia en `src-tauri/tests/data/cross/apk-anterior/`): prueba lo que pasa con un APK viejo |
| `pc-a-movil/` | PC: `cross_contract_phone.rs` con `CROSS_FIXTURES_OUT=<esta carpeta>` (`agenda.json` e inventario reales) | celular: `src/test/crossContract.agenda.test.ts` |

Regenerar (los ids y las horas son deterministas):

```
# celular → PC (escribe aquí y, si se indica, en la copia del PC)
CROSS_FIXTURES_WRITE=1 CROSS_FIXTURES_PC_DIR=<PC>/src-tauri/tests/data/cross npx vitest run src/test/crossContract.generate.test.ts
# PC → celular (después de regenerar lo anterior; en el PC)
CROSS_FIXTURES_OUT=<celular>/src/test/cross-fixtures/pc-a-movil node scripts/probar-bd.mjs --test cross_contract_phone
```

Sin `CROSS_FIXTURES_WRITE` la prueba del celular compara lo que genera con la copia guardada y falla si el formato cambió.

## D9 — entregador y rol por día (PC real, rama `feat/pc-rol-por-dia`, commit 503d102)
`pc-a-movil/agenda-deliveryDetail-off.json`, `agenda-deliveryDetail-on.json`, `agenda-rolePerDay-on.json` y `workday-partial-results.json`
los generó el PC real (`src-tauri/tests/cross_contract_delivery.rs`). Se copiaron SIN cambios (leídos de GitHub con `gh api`, sin tocar ningún repo local).
Pruebas: `src/test/crossContract.delivery.test.ts` y `crossContract.rolePerDay.test.ts`. Si el PC los regenera y difieren, manda el PC.
