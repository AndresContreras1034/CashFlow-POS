# Rendimiento del celular · P1 (R-01 y R-02)

Rama `feat/movil-stock` (desde `feat/movil-integracion`). Esquema 6 → **7**.

## Qué se cambió

- **R-01 (stock cuadrático).** Migración 7: tabla `snapshot_products (barcode PK, stock, base_barcode, units)` con el
  último inventario aplanado. `PRODUCTS_WITH_STOCK` la usa en lugar de la CTE `snap`, que re-leía todo el JSON del
  inventario en cada consulta (listar productos, registrar una venta, editarla, aplicar un inventario). Las CTE
  `known`/`edit_adj` no cambian: «pendiente» (decision NULL) sigue restando; solo `decision='applied'` deja de restar.
- **R-02 (un commit por producto).** `applyInventory` hace UNA sentencia `INSERT … SELECT … json_each(…) ON CONFLICT`
  para todos los productos con precio. Reglas intactas: sin precio no se crea (y se informa en `withoutPrice`), sin
  barcode manda el SKU/id que ya envía el PC, cajas con `base_barcode`/`units`, respuesta `received`/`updated`/`withoutPrice`.
- **Atomicidad sin `BEGIN`.** El plugin SQL de Tauri no garantiza la misma conexión entre llamadas (ver cabecera de
  `mobileDb.ts`), así que no se usa `BEGIN/COMMIT`. La «transacción» es una sentencia: un disparador
  `snapshots_flatten` (AFTER INSERT ON snapshots) rehace `snapshot_products` en la MISMA sentencia que guarda el
  inventario, así tabla y snapshot nunca quedan desfasados. El `INSERT` de productos es una sola sentencia (atómica).
- **Migración idempotente.** La propia migración 7 rellena la tabla con el último inventario ya guardado (primer arranque
  tras actualizar, sin esperar un inventario nuevo). Repetirla deja lo mismo. No toca ninguna fila existente.
- **Respaldos.** `snapshot_products` es derivada: no va en `BACKUP_TABLES`. `restoreFrom` la vacía y la rehace al terminar
  de restaurar `snapshots`. Los respaldos con `schema_version` 5, 6 y 7 se restauran.

## Pruebas de equivalencia (`src/db/schemaV7.db.test.ts`)

La consulta anterior se conserva SOLO allí como oráculo (`ORACLE_SQL`, texto exacto de V6). 60 escenarios aleatorios con
semilla (productos repetidos, sin precio, cajas válidas e inválidas, ventas completadas/anuladas, jornadas aplicadas/
parciales/sin recibir, ventas de otros celulares, ediciones pendientes/aplicadas/rechazadas/en revisión/en línea) dan el
mismo `listProducts` que el oráculo. Se verificó que el oráculo detecta un cambio (al cambiar `decision='applied'` por
`IS NOT NULL` la prueba falla). Además: migración V6→V7 con datos, idempotencia, respaldos V5/V6/V7 y reglas de `applyInventory`.

## Medición antes / después

Método del apéndice A de la auditoría: `scripts/bench-stock.ts` (esbuild + `node:sqlite`), mediana de 5 corridas
(3 en `applyInventory`), catálogo de *P* productos con 60 jornadas aplicadas, ventas de 4 líneas (20 sin enviar, el
resto en jornadas enviadas). PC de desarrollo, SQLite de Node, no un celular real. Disco = WAL + `synchronous=FULL`.
Logs: `logs-movil-stock/bench-antes.txt` y `bench-despues.txt`.

| Caso (ms) | Antes | Después |
|---|---:|---:|
| `listProducts` · 2 000 prod · 1 500 ventas (mem) | 785,2 | 43,3 |
| `listProducts` · 6 000 prod · 1 500 ventas (mem) | 5 779 | 111,6 |
| registrar venta (`createSale`) · 2 000 prod (mem) | 802,8 | 43,1 |
| registrar venta (`createSale`) · 6 000 prod (mem) | 6 017 | 109,7 |
| `applyInventory` repetido · 2 000 prod (mem) | 857,3 | 34,5 |
| `applyInventory` repetido · 6 000 prod (mem) | 5 848 | 92,1 |
| 1.ª carga de 2 000 productos (mem) | 194,6 | 42,2 |
| 1.ª carga de 2 000 productos (**disco**) | 6 876,8 | 48,2 |
| `applyInventory` repetido · 2 000 prod (**disco**) | 710,7 | 43,2 |
| `listProducts` · 2 000 prod · 100 ventas (disco) | 578,3 | 56,6 |

Notas: el antes se midió con el código de `feat/movil-integracion` (78f4f79) y el después con este worktree, mismos
parámetros y misma máquina (con otros agentes en paralelo: hay ruido). Criterio de la auditoría: `listProducts` 2 000 < 40 ms
y 6 000 < 120 ms; **6 000 cumple (111,6)**, **2 000 queda en 43,3 ms (no llega a 40)**: unos 27 ms son el cruce y la
ordenación de 2 000 filas sin ninguna venta, no el JSON. 1.ª carga en disco < 100 ms: cumple (48,2).

## Qué NO se probó

Celular real (flash lento, Android WebView, plugin SQL de Tauri con su pool de conexiones). La atomicidad del disparador se
basa en el comportamiento de SQLite, no se probó contra el plugin. Pendiente P12 (apéndice B).
