# Nómina: ajuste por edición de ventas de períodos ya liquidados (P4b)

Migración **080** (`080_nomina_ajuste_por_edicion.sql`, aditiva y re-ejecutable). Código:
`src-tauri/src/modules/payroll/{edit_adjustments,service,calc}.rs`, enganche en `sales/sale_edits/import.rs`.
Pruebas: `tests/payroll_edit_adjustment_integration.rs`, `payroll/calc.rs` (unitarias).

## Decisión (la más conservadora del diseño §3.5)

El diseño dice «suma la diferencia a la base del período abierto». Donde admitía variantes se eligió siempre la que
**menos toca lo ya cerrado y menos sorprende al vendedor**:

| Tema | Decisión |
|---|---|
| Liquidación cerrada | **Nunca se reescribe** (ni cifras, ni fórmula, ni el trigger de inmutabilidad se relaja; la guarda de 065 ahora cubre también la foto del ajuste). |
| Cuándo nace el ajuste | Solo cuando una edición queda `applied` **y** `period_closed = true` (el administrador la aplicó desde «En revisión»). Edición en revisión, rechazada, huérfana, reemplazada o de un período abierto: **sin ajuste**. Las ediciones plegadas (camino 1) tampoco. |
| Importe | `base_delta` de la edición (total nuevo − total que tenía la venta en el PC), con signo, en la **base de comisión**; la comisión se calcula **una sola vez** sobre `max(0, ventas − devoluciones + ajustes)` (sin redondear por partes). |
| A qué período entra | Al **primer período del mismo vendedor que se cierre** después de registrarlo (el que contiene el día del registro o, si ese no se cierra, el siguiente). La vista previa lo muestra desde que se registra. |
| Reaplicar / revisión superior | Una sola fila pendiente por venta (`uq_pea_pending_sale`): una edición posterior **reemplaza** el ajuste pendiente (delta = total de hoy − total ya liquidado; la fila guarda el rastro `history`). Una edición ya incluida no vuelve a sumarse (idempotente por id de edición). Si ya se liquidó el ajuste, la edición siguiente crea una fila nueva con **solo la diferencia nueva**. |
| Base negativa | La comisión nunca es negativa (misma regla `max(0)` de las devoluciones): la parte del ajuste negativo que excede la base **no se descuenta ni se arrastra**; la pantalla y el CSV lo avisan. |
| Venta anulada después | El ajuste **no cuenta** (se ve marcado «venta anulada, no cuenta»), no se consume al cerrar y queda pendiente. |
| Vendedor sin comisión | El ajuste no se consume: sigue pendiente y se avisa. |
| Auditoría | Evento `payroll.edit_adjustment` al registrar/reemplazar; `payroll.close` guarda en su metadata los ajustes incluidos; la liquidación guarda la foto (`edit_adjustments_total`, `edit_adjustments`). |
| Visible en | Vista previa (columna «Ajustes por edición», con venta/edición de referencia), historial de liquidaciones, CSV (columnas y filas «Ajuste: …»), PDF (columna y sección), fórmula de la liquidación. La bandeja «Ediciones de ventas» lo explica al aplicar. |

## «Fiado pendiente» (informativo)

`PayrollLine.credit_pending` = fiado activo − abonos vigentes de las ventas completadas del vendedor en el período.
Solo se muestra («de lo cual fiado pendiente: $X») y en el CSV; **no** entra en ningún cálculo (la comisión sigue siendo
sobre lo vendido). Es la cifra de hoy, no una foto.

## Lo que NO cubre

* Anular una venta de un período ya liquidado no devuelve comisión (comportamiento anterior, sin cambios).
* Un ajuste negativo mayor que la base del período siguiente se recorta en 0 (ver arriba): no se arrastra al siguiente.
* Las cifras de períodos cerrados antes de la 080 no tienen ajustes (0 / vacío).
