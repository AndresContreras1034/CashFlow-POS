# T1b — Revisión independiente: importación de jornadas, devoluciones, ediciones, informes y proveedores (PC)

Base: `origin/feat/pc-integracion` @ b77679d (worktree `wt-pc-integracion`), solo lectura, cero cambios de código. Hecha desde el PC de mesa.
Marcas: **[verificado: archivo:línea]** lo leí en el código · **[deducido]** sale de lo leído pero no lo ejecuté · **[supuesto]** no pude comprobarlo.

## Alcance real (para no sobrestimar esta revisión)
Leí a fondo:
- `returns/calc.rs` completo, `returns/service.rs` completo y `returns/repository.rs` líneas 100-550 (`build_plan`, `create_return_with`, `check_report_origin`).
- `sales/sale_edits/apply.rs` líneas 225-365 y 575-805 (pasos 1-7 y 11-12, stock y fiado) y `sale_edits/import.rs` líneas 380-570 (huérfanas, `fold_inline`).
- `sales/workday_import/mod.rs` líneas 985-1065 (impuesto, pagos, fiado) y 1625-1661 (`allocate_proportionally`).
- `suppliers/import.rs` líneas 380-580 (`analyze`, inicio de `apply_supplier_import`).
- Migración 081 completa.
- Búsqueda de patrones de riesgo (`unwrap`, `as i32`, sumas sin control) en `workday_import/*`, `seller_reports/*`, `sale_edits/*`, `suppliers/import.rs`.

NO leí a fondo: `workday_import/{pending,schema,snapshot,dismissed,edit_support,error}.rs`, el resto de `workday_import/mod.rs` (≈1.100 líneas), `returns/repository.rs` 550-823 (`void_return`, listados), `sale_edits/{parse,diff,service,decisions}.rs`, `seller_reports/{money,validation,link,service,import,validate}.rs` (solo patrones y firmas, no la lógica), `suppliers/import.rs` 1-380 y 580-697. No ejecuté pruebas ni compilé.

## Resumen
No encontré ningún error 🔴 que pierda o invente dinero en lo leído. Hay 2 hallazgos 🟡 y 4 🟢. Lo más sólido: devolución acumulada exacta (`f(ya+ahora) − f(ya)`), bloqueo de venta y variantes en orden antes de calcular, idempotencia por clave con `pg_advisory_xact_lock`, y la regla de que un fiado con abonos no se puede quitar.

## 🟡 Hallazgos medios

### 🟡-1 Edición de venta: la comprobación de fiado y abonos se hace antes de recalcular, y el stock negativo solo se vigila en modo automático
En `apply.rs` el fiado y los abonos se leen en el paso 5 [verificado: apply.rs:292-318] y la verificación `new_credit < paid_in` ocurre ahí [verificado: apply.rs:320-326]. El caso `new_credit == 0 && paid_in > 0` se trata mucho después, en el paso 11 [verificado: apply.rs:590-599], y solo ENTONCES se frena. Mientras tanto el paso 6 (`plan_edit`) ya consultó el catálogo y reservó trabajo. No es un error de dinero (la transacción no aplica nada hasta el paso 12), pero la lógica del fiado está repartida en tres sitios y es fácil que un cambio futuro aplique uno sin los otros.
En el mismo flujo, el control «dejaría el stock en negativo» solo existe con `mode == Mode::Auto` [verificado: apply.rs:600-626]. En modo manual el administrador puede aplicar y dejar stock negativo en variantes con `allow_negative = false`; no vi que el movimiento de entrada/salida lo impida más adelante [supuesto: `apply_route_sale_out` podría rechazarlo; no lo leí].
- Efecto: stock negativo posible en variantes que lo prohíben, solo por camino manual; el dinero cuadra.
- Propuesta: aplicar el mismo bloqueo (con confirmación explícita del administrador) también en modo manual, o comprobar dentro de `apply_route_sale_out`.

### 🟡-2 Edición huérfana: cada reintento reevalúa hasta 200 filas dentro de la transacción de importación
`retry_orphans` toma `LIMIT 200` huérfanas y llama a `evaluate` por cada una, con un subpunto de guardado, en cada importación [verificado: sale_edits/import.rs:392-402 y 419-441]. El tope por pasada existe, pero no hay antigüedad mínima entre reintentos: una huérfana que no encuentra su venta se reevalúa en TODA importación hasta cumplir `ORPHAN_DAYS`. El costo es proporcional a (huérfanas × importaciones). [deducido: no medí cuántas huérfanas reales hay.]
- Efecto: lentitud de la importación cuando hay muchas ediciones sin venta; no pierde dinero.
- Propuesta: guardar `last_retry_at` y no reintentar antes de N minutos, igual que se hizo con los abonos en E5 (R-T1-2).

## 🟢 Hallazgos bajos

### 🟢-1 `allocate_proportionally` está duplicada
Existe una copia en `sales/repository.rs:74-98` y otra idéntica en `workday_import/mod.rs:1641-1661` [verificado: las comparé línea a línea; hoy son iguales]. Devoluciones usa la de `sales::repository` (`returns/calc.rs:14`) y la importación de jornadas usa la suya: el cálculo de `returns` asume «el MISMO reparto proporcional que usa la venta» [verificado: returns/calc.rs:3-6]. Si una de las dos copias cambia el desempate de restos, la devolución de una venta importada se desviaría 1 unidad de moneda por línea sin que ningún test lo detecte.
- Propuesta: borrar la copia de `workday_import` y usar `crate::modules::sales::repository::allocate_proportionally`; o un test que compare ambas.

### 🟢-2 `(amount - allocated) as usize` sin guardia
`take((amount - allocated) as usize)` [verificado: repository.rs:93 y workday_import/mod.rs:1657]. Con pesos no negativos `allocated ≤ amount`, así que no ocurre hoy; si algún día un peso negativo pasara el `max(0)`, un valor negativo se convertiría en un `usize` gigante (el `take` no fallaría, solo sumaría a todas las líneas). [deducido]. Propuesta: `debug_assert!(allocated <= amount)`.

### 🟢-3 Sumas de pagos sin control de desborde en la edición
`plan.payments.iter().map(|p| p.amount).sum()` [verificado: apply.rs:408] y en `snapshot_of_sale` [verificado: sale_edits/import.rs:471-474 y 555-563], mientras que la importación original sí usa `checked_add` [verificado: workday_import/mod.rs:1022-1024]. Los importes vienen del celular (JSON). [supuesto: `plan_edit` los valida antes con los mismos límites; no lo leí.] En release un desborde se envuelve en silencio.
- Propuesta: `checked_add` o un tope de monto por pago al parsear.

### 🟢-4 Conversión `as i32` de la cantidad total devuelta
`plan.total_units as i32` [verificado: returns/repository.rs:398] y `already as i32` [verificado: repository.rs:219]. Las cantidades por línea son `i32`, pero la suma de unidades de una devolución se acumula en `i64` y se recorta; con una venta de más de 2.147 millones de unidades (imposible en la práctica) se truncaría. Con cantidades fraccionarias en milésimas (E2, migración 082) este mismo código SÍ puede acercarse: 2.147.483 unidades de una sola línea ya serían `i32::MAX` en milésimas. [supuesto: depende de cómo E2 reescribió `sale_returns`; no lo vi en esta base.] Propuesta: usar `i32::try_from` y rechazar, o `BIGINT` en la columna.

## Migración 081 (revisada completa)
Correcta y re-ejecutable: `INSERT … ON CONFLICT DO NOTHING` y `CREATE INDEX IF NOT EXISTS` [verificado: 081_proveedor_productos.sql:18-40]. Una nota, no un error: el `last_cost` toma la última compra confirmada con `line_total > 0`, así que para un producto cuya última compra fue con descuento fuerte (no bonificación) el «costo habitual» queda bajo. Es la intención declarada en el comentario. El índice es por `lower(btrim(sku))`; la importación de proveedores compara `code.to_lowercase()` contra un mapa [verificado: suppliers/import.rs:420], así que si el SKU guardado trae espacios laterales el mapa y el índice no coinciden. [supuesto: el mapa se arma con el mismo `btrim`; no leí esa parte.]

## Lo que está bien (verificado)
- Devolución: valor acumulado `f(ya+ahora) − f(ya)` con `i128`, así devolver todo vale exactamente lo cobrado y la suma de parciales no deriva [returns/calc.rs:38-70]; pruebas incluidas para 0, 1 y 2 decimales.
- Bloqueo en orden: venta `FOR UPDATE`, luego variantes ordenadas por id `FOR UPDATE` (sin deadlock entre devoluciones) y lo ya devuelto se lee DESPUÉS del bloqueo [returns/repository.rs:127-180].
- Idempotencia: `pg_advisory_xact_lock` sobre la clave antes de consultar `sale_returns` [returns/repository.rs:309-323].
- La devolución exige que la suma de netos por línea sea igual al total de la venta; si no, `InconsistentSale` [returns/repository.rs:188-196].
- Informe del vendedor: la devolución de dinero no puede superar lo aceptado por producto, el informe se bloquea `FOR UPDATE` y solo admite una devolución de dinero [returns/repository.rs:503-546].
- Edición de venta: una edición a la vez por venta (`FOR UPDATE`), orden de revisiones, coherencia fecha/total, y un fiado con abonos no se puede quitar ni bajar de lo abonado [sale_edits/apply.rs:238-260, 320-326, 590-599].
- Importación de jornadas: pagos + fiado deben sumar el total, con `checked_add` [workday_import/mod.rs:1015-1035].
- Importación de proveedores: bloqueo asesor para que dos importaciones a la vez no dupliquen, y `ON CONFLICT DO NOTHING` al crear proveedores [suppliers/import.rs:548-578].

## Qué recomiendo revisar después (no hecho aquí)
`returns/repository.rs::void_return` (anulación y reversión de stock), `seller_reports/validation.rs::validate` (stock al validar un informe y que no se aplique dos veces con `stock_from_report`), `workday_import/pending.rs` (reintentos) y la rama de impuestos de `workday_import` con montos grandes.
