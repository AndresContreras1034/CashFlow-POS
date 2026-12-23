# T5 · Rendimiento con volumen (E7)

> Estado: corrida a escala 100 % COMPLETA (dos veces: antes y después de la 089). Clippy no se ejecutó (cierre pedido por el coordinador).

Prueba a mano `src-tauri/tests/volumen_rendimiento.rs` (`#[ignore]`, `node scripts/probar-volumen.mjs [escala %]`).
Base desechable, sembrada con `generate_series`: **3 vendedores × 3 años = 157.584 ventas**, 551.544 ítems, 126.068 pagos,
1.001.544 movimientos de inventario, 2.814 jornadas importadas con payload ≈ 60 KB, 31.516 fiados (28.365 abonos),
3.000 clientes, 1.000 productos. Base total 374 MB. Siembra: 57 s. Los planes salen de `auto_explain`
(`log_min_duration`, ANALYZE+BUFFERS) del propio PostgreSQL de la prueba. Cada consulta: 3 ejecuciones (mediana y primera).

## Tiempos a escala 100 % (ms, mediana)

| Pantalla / consulta | ms | Plan (resumen) | Índice faltante |
| --- | ---: | --- | --- |
| Reporte por categoría, 2 años (máx.) | 1928 | `idx_sales_created_at` + seq scan `sale_items` + 5 CTE materializadas, ventana con *external merge* 12 MB | ninguno (cuello: CTE/ventana/work_mem) |
| Reporte productos más vendidos, 2 años | 1317 | igual que el anterior | ninguno |
| Reporte por categoría, 1 año | 953 | igual | ninguno |
| Reporte productos más vendidos, 1 año | 651 | igual | ninguno |
| Reporte indicadores, 2 años | 548 | CTE de ítems + costos | ninguno |
| Reporte serie de ventas, 2 años | 500 | idem | ninguno |
| **Importar jornada de 300 ventas (escritura)** | **15.076 → 1.575** | búsqueda «ya recibida por contenido»: *Parallel Seq Scan* de `imported_workday_sales` (157 k filas) por cada venta | **`imported_workday_sales(sale_id)` → migración 089 (aplicada)** |
| Nómina (semana/quincena/mes) | 444 / 437 / 446 | seq scan de `sales` (157 k) e `imported_workday_sales`, filtro por `(created_at AT TIME ZONE tz)::date` (no usa índice) | rango sargable sobre `sales.created_at` (propuesta) |
| Kardex «solo ventas», página 3000 | 366 | *Parallel Seq Scan* de `inventory_movements` (551 k «sale») + sort externo 70 MB | `(movement_type, created_at DESC, id DESC)` (propuesta) |
| Reporte indicadores, 1 año | 323 | — | ninguno |
| Tablero de jornadas, 60 días (resumen) | 311 | `idx_workday_imports_shift_day` + `left(payload->'shift'->>'opened_at',10)` sobre 150 payloads de 60 KB (TOAST) + sort externo 4,4 MB | columna/índice `shift_day` calculado (propuesta) |
| Ventas: un año por efectivo / página 1 / mes | 305 / 217 / 207 | — | — |
| Serie de ventas, 1 año | 274 | — | — |
| Ventas por vendedor y mes (36 meses) | 249 | seq scan `sales` + `imported_workday_sales` + sort externo | mismo rango sargable |
| Fiados: lista (pendientes / sin filtro) | 121 / 123 | seq scan `fiados` (31 k) + LATERAL de abonos (31 k bucles por `idx_fiado_payments_fiado`) | ninguno útil (el estado se calcula) |
| Fiados: totales / de un vendedor | 63 / 53 | idem | — |
| Reporte por categoría/productos, 30 días | 101 / 92 | — | — |
| Kardex: primera página (todos) | 85 | índice de fecha | — |
| Kardex: un producto (variante / product_id / año) | 3 / 4 / 2 | ya con índice | **no hace falta** `(variant_id, created_at DESC, id DESC)` hoy |
| Cierre semanal (detalle / resumen) | 39 / 41 | índice `idx_workday_imports_shift_day` | — |
| Resto de reportes (pago, mapa, clientes, sin movimiento, valoración, rotación) | 2–122 | — | — |

(La lista completa con «primera ejecución» está en `C:\dev\logs-e7\completo2.txt`. Conteos y planes en `completo.txt`, corrida «antes».)

## Los 5 reportes más lentos (>500 ms) — solo propuestas

Ninguno se arregla con un índice: `idx_sales_created_at` ya se usa y `sale_items` se lee por `idx_sale_items_sale` o seq scan
(1/3 de la tabla). El costo es de cálculo: CTE `filtered_sale_items` materializada (≈183 k filas por año), prorrateo con
ventanas (`SUM() OVER`) que se derrama a disco (*external merge* 12 MB; `work_mem` por defecto 4 MB), y agregados repetidos.

1. **Por categoría (2 años, 1,9 s)** y 3. **(1 año, 0,95 s)**: calcular `gross_alloc/tax_alloc` una vez por línea ya en `sale_items` (columna o vista materializada por día), o `SET LOCAL work_mem='32MB'` en la transacción del reporte.
2. **Productos más vendidos (2 años, 1,3 s)** y 4. **(1 año, 0,65 s)**: comparte la misma CTE con el anterior; se resuelve junto.
5. **Indicadores (2 años, 0,55 s)**: mismo prorrateo; un resumen diario precalculado (`sales_daily_summary`) lo bajaría de ~0,5 s a decenas de ms.

Estos tiempos son de rangos de 1–2 años; el uso habitual (30 días) es 90–100 ms. No se tocó ninguna consulta de reportes (resultados idénticos por construcción).

## Migración 089 (hecha: única consulta de pantalla/flujo que justificaba índice)

`089_indices_volumen.sql`: `CREATE INDEX IF NOT EXISTS idx_iws_sale ON imported_workday_sales (sale_id)`.
Antes/después medido en la misma base grande, con 60 consultas reales de «ya recibida por contenido»:
**2.559 ms → 21 ms**, y la prueba exige `assert_eq!` de los resultados (mismo conjunto de filas). Importar 300 ventas: **15,1 s → 1,6 s**.

## Propuestas (<500 ms, sin hacer)

- Nómina / ventas por vendedor: cambiar `(created_at AT TIME ZONE tz)::date BETWEEN a AND b` por `created_at >= a AT TIME ZONE tz AND created_at < (b+1) AT TIME ZONE tz` (usa `idx_sales_created_at`; 444 → decenas de ms).
- Kardex filtrado por tipo con páginas profundas: `(movement_type, created_at DESC, id DESC)`; y keyset en lugar de OFFSET. Por producto ya es 2–4 ms.
- Tablero de jornadas: columna generada `shift_day` (o índice por expresión `left(payload->'shift'->>'opened_at',10)`) para no leer los 60 KB por fila.
- Fiados: aceptable (≈120 ms con 31 k); si crece, guardar el saldo en el fiado.

## Límites declarados

- Disco **C: compartido** con otras sesiones y el semáforo de trabajos pesados; PostgreSQL desechable en el mismo disco. Los ms absolutos varían; la proporción entre consultas es lo fiable. Latencia del disco no medida de forma sostenida (`medir-disco.ps1` no se pudo leer a tiempo): no se repitieron corridas innecesarias.
- Base recién sembrada y con `ANALYZE`; sin *cache* caliente de producción y con un solo cliente (sin concurrencia). Las medianas de 3 ejecuciones incluyen caché de PostgreSQL ya poblado tras la primera.
- Datos sintéticos uniformes (56 ventas/día/vendedor, 1–5 ítems); datos reales con más variedad de productos y clientes pueden cambiar cardinalidades.
- Mide la capa de servicio (Rust + SQL), no el pintado de la interfaz ni la red.
- Importación: `payload` de ≈ 60 KB por jornada sembrado con relleno; el tamaño de TOAST es representativo, no idéntico al real.
- Fuera de la medición: sincronización, relé, exportaciones PDF/Excel.
