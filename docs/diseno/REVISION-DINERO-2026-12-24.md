# Revisión de dinero línea por línea — 2026-12-24

**Solo lectura**: no se cambió ninguna lógica de dinero. Se entregan las reproducciones como pruebas `#[ignore]`
(`src-tauri/tests/revision_dinero_repro.rs`); cada una afirma el comportamiento ESPERADO, así que **falla hoy si el
defecto es real**:

```
node scripts/probar-bd.mjs --no-fail-fast --test revision_dinero_repro -- --ignored --nocapture
```

Alcance leído completo: `payroll/calc.rs`, `payroll/service.rs` (cálculo, cierre, atribución, ajustes),
`payroll/edit_adjustments.rs`, `returns/calc.rs` + `returns/repository.rs` (plan, crear, anular),
`sales/repository.rs` (`void_sale`), `fiados/service.rs`, `workday_import/cash.rs`, `reports/sellers.rs`,
`reports/summary.rs` (resumen de vendedor/devoluciones), `reports/receivables.rs`, y el cruce con
`sale_edits/apply.rs`.

## Defectos reales (reproducidos)

### H1 · ALTA · Anular una venta deja viva su cuenta por cobrar (fiado)
- `sales/repository.rs:569-706` (`void_sale`): repone stock, marca la venta anulada y audita, pero **no mira el fiado**.
  Ni el servicio (`sales/service.rs:111`) ni nada lo bloquea o lo anula (la edición de ventas SÍ maneja el fiado:
  `sale_edits/apply.rs:298-330,785-815`).
- Efecto: «Cuentas por cobrar», saldos por tienda y los totales de Fiados siguen cobrando una venta que ya no existe
  (`fiados::totals` y `receivables::aging` solo filtran `fiados.status = 'active'`), y los abonos ya cobrados quedan
  sueltos. Dinero real: la tienda aparece debiendo.
- Repro: `h1_voided_sale_leaves_its_credit_receivable` → «la tienda sigue debiendo 840000 por ella».
- Arreglo propuesto (S–M): en `void_sale`, si hay fiado activo con abonos vigentes → rechazar («anula primero los
  abonos del fiado»); si no tiene abonos → anular el fiado en la misma transacción con motivo «venta anulada #N»,
  y auditarlo. (Misma regla que ya usa `fiados::void`.)

### H2 · MEDIA · Anular una devolución DESPUÉS de liquidar no repone la comisión descontada
- `payroll/service.rs:45-70` descuenta la devolución en el período en que se REGISTRA; `returns/repository.rs:563-690`
  (`void_return`) no avisa a la nómina. Si el período ya está liquidado (inmutable) y luego se anula la devolución
  (error de captura), el vendedor pierde esa comisión para siempre; para las ediciones de ventas sí existe un ajuste
  pendiente (`edit_adjustments.rs`), para las devoluciones anuladas no.
- Repro: `h2_voiding_a_settled_return_never_gives_the_commission_back` → comisión total 210 000 en vez de 420 000
  (10 % de 4,2 M; se descontó 210 000 por una devolución que nunca existió).
- Arreglo propuesto (M): al anular una devolución cuya fecha de registro cae en un período ya liquidado del vendedor,
  crear un ajuste pendiente positivo (mismo mecanismo y tabla que P4b, `delta = +valor`, con la nota «devolución #N
  anulada»). **Cambia dinero de nómina futura → requiere tu OK.**
  **Corregido (25-12, migración 100, con OK del dueño):** se repone en la primera liquidación que se cierre después, con el
  porcentaje de ESE período (igual que las ediciones) y solo por lo que de verdad bajó la base (que nunca baja de 0). No
  recalcula devoluciones anuladas antes de esta versión.

### H3 · MEDIA · Una devolución cae en meses distintos según dónde se mire
- Pantalla «Devoluciones» (`returns/repository.rs:721-780`, filtro `return_date`, la fecha que escribe quien registra)
  vs. reportes (`reports/returns_report.rs:154`, `sellers.rs:183`, `summary.rs:252`) y nómina
  (`payroll/service.rs:57`), que cuentan `created_at` (cuándo se registró). Una devolución de noviembre registrada hoy
  aparece en noviembre en la pantalla y en diciembre en el reporte y la nómina.
- Repro: `h3_a_late_registered_return_lands_in_different_months_depending_on_the_view` → pantalla 420 000, reporte 0.
- Es una decisión de criterio (el de nómina/reportes es el correcto para no reescribir períodos cerrados y está
  documentado en el código), pero la pantalla no lo dice. Arreglo propuesto (S, sin tocar cifras): mostrar en la
  pantalla «Registrada el …» junto a la fecha elegida y rotular los totales «por fecha de la devolución»; o filtrar
  por fecha de registro. Decide el dueño cuál es la fecha oficial.

## Observaciones sin prueba (diseño o bajo riesgo)

- **H4 · MEDIA · Abono sin clave de idempotencia** (`fiados/service.rs:375-424`): reintentar la misma orden registra
  DOS abonos (cada uno ≤ saldo, así que pasan). La pantalla bloquea el doble clic, pero un reintento de red/comando
  no. Arreglo (M): `idempotency_key` en `fiado_payments` (migración) igual que ventas y devoluciones.
  **Corregido (25-12, migración 099):** la clave va en `fiado_payment_requests`, porque un abono por cliente crea
  varios abonos con una sola orden. Pruebas: `fiados_payment_idempotency_integration.rs`.
- **H5 · INFO · Venta anulada DESPUÉS de liquidar**: la comisión ya pagada no se recupera (el diseño dice que el
  negocio absorbe). Es regla de negocio; si se quiere recuperar habría que ajustar con signo negativo (hoy el ajuste
  solo existe para ediciones).
- **H6 · INFO · Base de comisión con piso en 0** (`payroll/calc.rs:``compute_line`): si las devoluciones de un período
  superan las ventas, el exceso se pierde (no se arrastra al siguiente). Es la regla documentada («no se le cobra a la
  persona»); ojo si el dueño espera arrastre.
- **H7 · BAJA · Unidades de devoluciones fraccionadas** (`returns/repository.rs:58`, `ceil_units`): `total_units` y
  `sale_return_items.quantity` guardan el techo por línea, así que dos devoluciones de 0,5 kg suman 2 «unidades»
  (1 real). `sales_daily_returns.units` (`summary.rs:246`) hereda ese techo. El dinero y el stock usan milésimas y son
  exactos. Fracciones están apagadas en producción: sin efecto hoy.
- **H8 · INFO · «Día» de la jornada**: tablero, caja de jornadas y «jornadas por resolver» usan los 10 primeros
  caracteres de `shift.opened_at` (día local del celular, `cash.rs:23-28`, `service.rs:708`), mientras ventas,
  devoluciones y nómina usan la hora del negocio de `created_at`. Con celular y negocio en la misma zona coinciden;
  un turno que cruza medianoche reparte sus ventas en dos días en la nómina pero cuenta como uno en el tablero.
- **H9 · INFO · La caja de la jornada no se contrasta**: `closing_expected` es lo que dice el celular
  (`cash.rs:37-66`); el PC no lo recalcula con las ventas en efectivo importadas. Útil como control futuro.

## Lo verificado sin hallazgos

- **Redondeo**: una sola vez al final de cada operación, mitad hacia afuera (`types::money`). Comisión
  (`commission_amount`), prorrateo (`prorated_salary`: `base × num / den`, base ≤ 10¹³ × 366 cabe en `i64`),
  reserva y comisión sobre fiado (acotada ≤ comisión total). Sin centavos que se pierdan ni se inventen.
- **Reparto de devoluciones** (`returns/calc.rs`): valor acumulado `f(k) = redondeo(total·k/Q)` y cada devolución
  vale `f(ya + ahora) − f(ya)`: la suma de partes es EXACTAMENTE el todo (prueba exhaustiva existente con
  milésimas, descuento de línea, descuento global e IVA), con `i128` y sin flotantes; el IVA nunca supera el valor.
- **Doble conteo de devoluciones**: solo `status = 'confirmed'` y venta `completed`; anular la venta con devoluciones
  está bloqueado (`HasReturns`), las devoluciones no pasan de lo vendido por línea (`ExceedsAvailable`), idempotencia
  por clave y bloqueo de venta/variantes `FOR UPDATE`. La nómina resta la devolución una sola vez (período de
  registro) y el reporte de vendedores usa el mismo criterio y la misma atribución (`DISTINCT sale_id, worker_id`,
  única por `imported_workday_sales`).
- **Nómina vs. reporte de vendedores**: misma atribución, mismo estado `completed`, misma zona horaria del negocio
  y misma resta de devoluciones. Única diferencia: el reporte excluye cortesías (`courtesy_reason`) y la nómina no;
  una cortesía tiene total 0, así que el dinero no cambia (solo el número de tiquetes).
- **Zona horaria**: todos los cortes de día/mes convierten con `AT TIME ZONE app_settings.timezone` (ventas,
  devoluciones, resumen, nómina); los períodos usan fechas locales; ciclos `pay_day` (1–28) y `every_n_days` no
  dependen de que exista el día 29–31; hay pruebas de cruce de mes/año en Bogotá.
- **Ventas importadas dos veces**: clave única por (celular, venta); `fiados` única por (celular, fiado); caja de
  jornada única por (celular, turno) y gana la exportación más reciente.
- **Ediciones de ventas ya liquidadas**: ajuste pendiente único por venta (una edición posterior reemplaza, no suma
  dos veces), no se reescribe la liquidación, no cuenta si la venta se anuló, no se consume sin comisión.
- **Abonos**: no pasan del saldo (servicio + candado de base), anular un abono devuelve el saldo, no se anula un
  fiado con abonos vigentes, totales de «Fiados» y «Cuentas por cobrar» coinciden (misma regla `total − abonos`).

## Para que decida el dueño

H1 (arreglo S–M, recomendado ya), H2 (necesita OK: cambia nómina), H3 (qué fecha es la oficial), H4 (migración).
