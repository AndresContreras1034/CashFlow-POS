# T1 — Revisión independiente del código de dinero (PC)

Base: `git diff 2d0f148..b77679d` (feat/pc-integracion), solo lectura. Hecha desde el PC de mesa.
Marcas: **[verificado: archivo:línea]** lo leí en el código · **[deducido]** sale de lo leído pero no lo ejecuté · **[supuesto]** no pude comprobarlo.

## Alcance real (para no sobrestimar esta revisión)
El diff completo son 82 archivos y unas 10.300 líneas. NO lo revisé entero. Leí a fondo:
- `src-tauri/src/types/quantity.rs` (funciones de dinero y cantidades, líneas 50-215).
- `src-tauri/src/modules/fiados/import.rs` (`apply_payment`, `retry_pending_payments`, `reject`, líneas 198-224 y 340-496).
- `src-tauri/src/modules/payroll/edit_adjustments.rs` (líneas 80-240) y la migración `080_nomina_ajuste_por_edicion.sql` completa.
- `src-tauri/src/modules/suppliers/supplier_purchases.rs`, `ensure_lines_linked` y mensajes (líneas 600-720).
- Diff completo de `presentations/service.rs` (código automático).
No revisé: `sale_edits/*`, `seller_reports/*`, `workday_import/*`, `returns/*`, `suppliers/import.rs`, la migración 081 y el SQL de `reports`. No ejecuté pruebas ni compilé.

## Resumen
No encontré ningún error 🔴 que pierda o invente dinero en lo leído. Los puntos fuertes son reales: aritmética en `i128` con control de desborde, restricciones UNIQUE y triggers en base de datos como segunda barrera. Hay 2 hallazgos 🟡 y 4 🟢.

## 🟡 Hallazgos medios

### 🟡-1 Abonos pendientes se reintentan sin límite
`retry_pending_payments` selecciona TODOS los rechazos `payment` con motivo «El fiado del abono no se ha recibido» del celular, en cada importación de fiados, sin tope ni antigüedad [verificado: fiados/import.rs:461-468]. Si el fiado de un abono nunca llega (fiado anulado en el celular, dato corrupto, celular reemplazado), ese rechazo se reintenta para siempre y cada importación hace una consulta de fiado por cada uno. Con miles de importaciones el costo crece sin cota.
- Efecto: lentitud progresiva de la importación, no pérdida de dinero.
- Propuesta: limitar a los últimos N días o N filas por celular, y marcar como «abandonado» el rechazo que supere el límite, visible para el dueño.

### 🟡-2 Choque de dos importaciones del mismo abono aborta toda la jornada
`apply_payment` mira si el abono ya existe (`known`) ANTES de bloquear el fiado [verificado: fiados/import.rs:399-408 y 410-417]. Si dos importaciones del mismo abono corren a la vez (reintento del celular, doble clic), ambas pasan esa comprobación; la segunda choca con `uq_fiado_payments_source UNIQUE (device_id, source_payment_id)` [verificado: migración 072_fiados.sql:70]. El error de base de datos sube con `?` y aborta TODA la transacción de importación en vez de contar «duplicado».
- Efecto: no se duplica dinero (la restricción lo impide), pero la jornada completa falla y hay que reintentar. [deducido: depende de si la importación ya serializa por exportación; no lo comprobé.]
- Propuesta: usar `INSERT … ON CONFLICT (device_id, source_payment_id) DO NOTHING RETURNING id` y devolver `Duplicate` si no devuelve fila, o bloquear el fiado antes de comprobar `known`.

## 🟢 Hallazgos bajos

### 🟢-1 Carrera al crear el ajuste de nómina pendiente
En `register_applied_edit`, el `SELECT … FOR UPDATE` no bloquea nada cuando aún no hay fila pendiente [verificado: payroll/edit_adjustments.rs:172-178]. Dos registros simultáneos de la misma venta pasan al `INSERT`; el índice único `uq_pea_pending_sale` [verificado: migración 080:33-34] hace fallar al segundo con error, no con datos duplicados. Es seguro para el dinero, pero produce un error visible en vez de acumular el ajuste. Propuesta: `pg_advisory_xact_lock(sale_id)` al inicio o reintentar una vez ante el error 23505.

### 🟢-2 Suma de `delta` sin control de desborde
`let delta = row.delta + edit.base_delta;` [verificado: payroll/edit_adjustments.rs:188]. En release las sumas `i64` no comprueban desborde. Los importes reales no se acercan, pero para coherencia con `quantity.rs` (que usa `checked_*`) conviene `checked_add`.

### 🟢-3 `boxes_available` multiplica sin comprobar
`stock_milli / (units * QTY_SCALE)` [verificado: types/quantity.rs:214]. `units` viene de la base y `presentation_consumed_milli` sí usa `checked_mul` (línea 206). Con `units` enorme sería un desborde. Propuesta: `units.checked_mul(QTY_SCALE)` y devolver 0 si falla; o limitar `units` a `MAX_UNITS` (que ya existe en `presentations/calc.rs`).

### 🟢-4 Código automático de presentación: comprobar y asignar no es atómico
`automatic_code` comprueba si `PR{id}` está libre y luego se asigna [verificado: presentations/service.rs, función `automatic_code` y su uso en `save`]. Un código escrito a mano `PR{id}` en otra transacción puede colarse en medio. [supuesto: existe un índice único de códigos de barras; `db_conflict` convierte el choque en error de usuario, pero no lo comprobé.] Efecto probable: un error raro y reintentable, no un código repetido.

## Lo que está bien (verificado)
- `line_amount`: cantidad entera exacta con `checked_mul`; fraccionaria en `i128` con control de desborde antes de redondear [types/quantity.rs:128-144].
- `parse_qty`: rechaza más de 3 decimales, dos separadores, caracteres raros y cero; límite de 9 dígitos enteros evita desborde en `whole_value * QTY_SCALE` [types/quantity.rs:54-107].
- `return_value`: calcula cada devolución como diferencia de prorrateos acumulados, así la suma de devoluciones parciales es exacta y nunca supera el neto [types/quantity.rs:178-199].
- Fiados: restricción única de abono por celular, trigger `fiado_payments_guard` y bloqueo `FOR UPDATE` del fiado al sumar lo abonado; el abono nunca supera el saldo.
- Nómina: el ajuste liquidado no se modifica ni se borra (trigger) y el registro es idempotente por `edit_row_id` en `history`.
- Compras: `ensure_lines_linked` usa `FOR KEY SHARE`, ordenado por `variant_id`, así que una desvinculación simultánea espera y no hay interbloqueo.

## Pendiente de verificar con una prueba real (no lo hice)
1. Que `delta` de nómina sea relativo a la revisión anterior y no al original: si cada edición guarda `base_delta` contra la venta original, sumar `row.delta + edit.base_delta` contaría doble. [supuesto] Mirar `sale_edits/apply.rs` y la prueba `payroll_edit_adjustment_integration.rs`.
2. Importación concurrente del mismo abono (🟡-2).
3. Lo no revisado listado arriba, en especial `sale_edits/apply.rs` (914 líneas) y `returns/repository.rs`.
