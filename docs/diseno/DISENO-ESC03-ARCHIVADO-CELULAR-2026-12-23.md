# Diseño: ESC-03 — archivado del historial viejo del celular (a 400 días)

Fecha: 2026-12-23 · Agente PC (solo diseño, **sin código**). **[V]** = leído en código (archivo); **[S]** = supuesto / sin verificar.
Objetivo: con ~1.000 ventas/semana el SQLite del celular crece (≈156.000 ventas en 3 años, §25 del backlog). Archivar lo viejo **sin perder nada que todavía pueda cambiar dinero, stock o fiado**.

## 1. Qué hay hoy en el celular [V: `src/db/mobileDb.ts`]
`sales(id, idempotency_key, data JSON)`, `snapshots` (inventarios recibidos), `exports` (cierres de jornada: `workdays`, `sent_sales`, `sent_reports`), y las tablas resumen que un disparador mantiene desde `exports`: `sent_sales(sale_id → shift_id, export_row)`, `sent_reports`, `shifts`; además `customers`, `visits`, `return_reports`, `sale_edits` (con `sent_export_id` y `decision`), `credit_payments` (con `sent_export_id`), `delivery_results`, `agenda`, `snapshot_products`, `sale_methods`, `meta`. Los índices `sales_day`, `sent_sales_*` y `shifts_*` ya sostienen las consultas por día.

## 2. Regla de oro: solo se archiva lo que ya NO puede cambiar nada
Una venta es **archivable** cuando se cumplen TODAS:
1. Tiene más de **400 días** (fecha Colombia de `created_at`).
2. Está en `sent_sales` (el PC ya la recibió) **y** su jornada fue confirmada por el PC (`applied_shift_ids` del último inventario la incluye, o `applied_before` la cubre).
3. No tiene fiado con saldo > 0 en el PC (si el celular no lo sabe → **no se archiva**: el fiado puede recibir abonos, que cuelgan de `credit_payments.sale_id`).
4. No tiene `sale_edits` pendientes (`sent_export_id IS NULL`) ni decisión «en revisión» ni informe de devolución (`return_reports.sale_local_id`) pendiente de validar.
5. No es la venta de un `delivery_results` sin enviar.
Todo lo que falle (3)–(5) se queda, aunque tenga 3 años.

## 3. Qué se archiva y qué se conserva en el celular
* **Se quita del uso normal** (se mueve a una tabla `sales_archive`, no se borra de golpe): el JSON `data` completo de la venta archivable, su edición y sus abonos ya decididos.
* **Se conserva siempre**: un **resumen por venta** (`id`, fecha, total, método, tienda, estado, `shift_id`) para que «Historial» y los totales por mes sigan sumando igual; `sent_sales`/`shifts` (son livianas); `customers`; el último inventario; las visitas de los últimos 400 días (las demás solo cuentan).
* Los **informes por mes** se recalculan desde el resumen: la suma debe coincidir **al peso** antes y después de archivar (prueba obligatoria).
* **Reversible**: archivar = mover, no borrar. Un botón «Ver ventas archivadas» las lee de `sales_archive`. Borrado definitivo solo a **800 días** y solo si el PC confirma recepción (ver §5).

## 4. Qué conserva el PC (no cambia)
El PC ya guarda todo en PostgreSQL (`imported_workday_sales`, fiados, ediciones). El archivado del celular **no envía nada al PC** y el PC **no archiva** por esto. Contrato: **ninguno nuevo** — el celular solo necesita saber qué incluyó el PC, y eso ya viaja en el inventario (`applied_shift_ids`, `applied_before`, `partial_shift_ids`, `unapplied_sale_ids`) [V: `workday_import/snapshot.rs`]. Una venta en `unapplied_sale_ids` **nunca** se archiva.

## 5. Riesgos y cómo se evitan
| Riesgo | Mitigación |
|---|---|
| Perder un fiado o abono pendiente | Regla 3: sin saber el saldo, no se archiva. Hoy el celular **no** recibe saldos de fiado [S]: por defecto **no archivar ventas a fiado** hasta que el PC publique «fiados abiertos por venta» (aditivo). |
| Editar o devolver una venta ya archivada | Se desarchiva sola al abrirla (se copia de vuelta) y queda protegida 30 días. |
| Archivado a medio hacer | Una sola transacción por lote de ≤ 500 ventas; si falla, nada cambia. |
| Restaurar un respaldo antiguo | `sales_archive` va dentro del mismo SQLite: el respaldo la incluye. Migración **nueva** (nunca editar las publicadas). |
| Reloj del celular mal puesto | La fecha límite se calcula con la fecha del último inventario recibido, no con el reloj. |
| Pérdida de rendimiento al archivar | Solo de noche / al cerrar jornada, por lotes; nunca durante una venta. |

## 6. Pruebas necesarias
1. 1.000 ventas de 500 días: se archivan solo las de > 400 días, enviadas, aplicadas y sin pendientes; las demás intactas.
2. Una venta con edición pendiente, con abono sin enviar, en `unapplied_sale_ids`, o a fiado → **no** se archiva.
3. Totales por día/mes/vendedor idénticos al peso antes y después (propiedad sobre datos aleatorios).
4. Desarchivar por edición/devolución y reexportar: el PC la recibe igual que si nunca se hubiera archivado (idempotencia por `(device_id, id)`).
5. Migración sobre un respaldo anterior; interrupción a mitad (matar el proceso) → base consistente.

## 7. Tamaño y orden
Celular **M** (migración + job + pantalla) y **no depende** del PC salvo la mejora opcional de «fiados abiertos por venta» (PC **S**, aditiva, capacidad nueva apagada). Hacerlo **después** de ADM-11 fase 2 y de F-13 para no mover dos contratos a la vez. **Estimación:** 4–6 h celular + pruebas.

## 8. No verificado
No se ejecutó ni compiló nada; los tamaños de archivo y tiempos son estimaciones. Sí se leyó el esquema del celular y el inventario del PC.
