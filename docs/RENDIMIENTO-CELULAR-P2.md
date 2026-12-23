# Rendimiento del celular · P2 (R-16)

Rama `feat/movil-perf2` (desde `feat/movil-integracion`, esquema 8). Esquema 8 → **9**.
Re-aplica lo útil de `perf/movil-sqlite` (commit `493c710`, cuya «migración 4» ya estaba ocupada) sin tocar esa rama.

## Qué se trajo (V9, aditiva e idempotente)

- `sales_creator`: índice por vendedor + estado + total (el filtro por vendedor cuenta y suma sin abrir el JSON).
- `sale_methods (method, sale_id)`: tabla de apoyo con los medios de pago de cada venta, mantenida por disparadores
  (`AFTER INSERT`, `AFTER UPDATE OF data`, `AFTER DELETE` en `sales`) y rellenada en la propia migración con `INSERT OR IGNORE`.
  `listSalesPage({paymentMethod})` usa `id IN (SELECT sale_id FROM sale_methods WHERE method = …)`.
- Es una tabla derivada: **no va en el respaldo** (`BACKUP_TABLES` no cambia); al restaurar, los disparadores de `sales` la
  rehacen. Respaldos V7, V8 y V9 se restauran en V9 (prueba incluida).
- Se conservaron V7 (`snapshot_products`) y V8 (`credit_payments`) y toda la lógica de stock/ediciones/fiados: el diff de
  `mobileDb.ts` es solo la migración V9, el `export` de `PRODUCTS_WITH_STOCK` (para la prueba) y la línea del filtro por medio de pago.

## Qué se descartó y por qué

- **Reescritura de `uncounted` («catálogo sin recorrer `sent_sales`»): descartada.** Tras P1 ya no aporta. Se midió, intercalado
  y 3 rondas, con 2 000 productos y 15 000 ventas en 365 jornadas (`logs-movil-perf2/ab-exploratorio-uncounted.txt`):
  `listProducts` con la consulta de V8 (75,3 / 75,2 / 56,4 ms), V9 sin la reescritura (89,9 / 62,7 / 96,7) y V9 con ella
  (93,4 / 60,8 / 99,9): sin diferencia más allá del ruido de la máquina, y la reescritura añade una subconsulta
  `DISTINCT` más que mantener. El cuello que justificaba la mejora (la CTE `snap` cuadrática) ya lo quitó P1.
- Su banco `mobileDb.bench.test.ts` (500 productos, 50 000 ventas): sustituido por `scripts/bench-p2.ts` (método del apéndice A,
  2 000 productos).
- Su commit de tiempos holgados en `backupRoundtrip.test.ts` (52d27a5): no se aplicó; en la suite actual no hubo
  tiempos agotados (suite completa verde, 109 archivos).

## Equivalencia (`src/db/schemaV9.db.test.ts`)

La consulta anterior del historial (recorrer el JSON con `EXISTS … json_each`, `json_extract(created_by)`) se conserva SOLO en
la prueba, como oráculo (`oldPage`). Sobre una base V8 con datos (pagos múltiples, repetidos y sin pagos; anuladas;
varios vendedores y días; jornadas aplicadas/parciales/sin aplicar) se calcula cada resultado con el oráculo ANTES de migrar,
se migra y se compara con `listSalesPage` para una matriz de 361 combinaciones de filtros (ids, total y suma).
También: el catálogo (`PRODUCTS_WITH_STOCK`) da idéntico antes y después de migrar; `sales` no cambia; `sale_methods` coincide
con los JSON; los planes usan `sales_creator` y `sale_methods`; los disparadores siguen vender/anular/editar/borrar;
repetir V9 (corte a medias) no cambia nada; respaldos V7/V8/V9 restauran en V9.

## Medición antes / después

Método del apéndice A: `scripts/bench-p2.ts` (esbuild + `node:sqlite`), mediana de 3 corridas (5 en disco/15 000), 2 000
productos, ventas de 4 líneas en 365 días, 3 vendedores, 3 medios (1 de cada 7 con pago mixto), 20 sin enviar, resto en jornadas
enviadas. Antes = `feat/movil-integracion` (48a80ab); después = este worktree. PC de desarrollo con otros agentes en paralelo
(ruido de ±30 %), SQLite de Node, no un celular real. Disco = WAL + `synchronous=FULL`. Logs: `logs-movil-perf2/final.txt`,
`disk15.txt`. Tiempos en ms.

| Caso | 1 500 v. antes | 1 500 v. después | 15 000 v. antes | 15 000 v. después |
|---|---:|---:|---:|---:|
| Historial por vendedor (mem) | 5,2 | 2,0 | 49,6 | **4,1** |
| Historial por medio de pago (mem) | 7,9 | 4,0 | 73,2 | **21,6** |
| Historial filtros combinados (mem) | 11,8 | 3,7 | 171,6 | **16,9** |
| Historial por vendedor (disco, 15 000 · 5 corridas) | 3,6 | 1,8 | 50,6 | **4,9** |
| Historial por medio de pago (disco) | 5,7 | 2,5 | 87,9 | **37,9** |
| Historial filtros combinados (disco) | 7,6 | 2,4 | 155,8 | **34,9** |
| Historial sin filtro / por día (mem) | 1,0 / 0,7 | 1,1 / 0,7 | 5,0 / 1,2 | 3,7 / 1,0 |
| `listProducts` (mem) | 41,4 | 49,4 | 72,7 | 63,2 |
| `listProducts` (disco, 15 000 · 5 corridas) | 26,5 | 32,0 | 58,4 | 59,9 |
| `createSale` (disco, 15 000 · 5 corridas) | 35,9 | 42,5 | 60,5 | 59,8 |

Lectura: con 15 000 ventas el filtro por medio de pago baja de 73–88 a 22–38 ms y por vendedor de 50 a ~5 ms; los filtros
combinados bajan ~5×. Criterio de la auditoría «medio de pago < 30 ms con 15 000 ventas»: **se cumple en memoria (21,6) y NO
en disco con `synchronous=FULL` (37,9)**; lo que queda es contar y sumar `total` de ~5 000 ventas coincidentes abriendo su JSON
(el índice no cubre el total por medio de pago). `listProducts`, `createSale` y el historial sin filtro/por día no cambian
(diferencias dentro del ruido; una corrida disco 15 000 de 3 rondas mostró 95 vs 37 ms en `listProducts`, no se reprodujo con
5 corridas intercaladas: 59,9 vs 58,4). Costo: un `INSERT` extra por venta por el disparador (no detectable en `createSale`).

## Qué NO se probó

Celular real (flash lento, WebView, plugin SQL de Tauri y su pool de conexiones: los disparadores corren dentro de la sentencia,
no se probó contra el plugin). Migración sobre 45 000+ ventas en dispositivo (en la rama vieja se midieron ~8 s en emulador
para la migración con 45 000 ventas; aquí solo hasta 15 000, y la migración en el PC no se cronometró por separado).
Pendiente P12 (apéndice B).
