# Cobro simplificado en el PC (paso P1): «Pagado (sin método)» y fiado

Complementa a `CONTRATO-VENTAS-DEVOLUCIONES-EDICION.md` (§2). No hay migraciones nuevas ni cambios de contrato: P0
ya guarda `sale_payments.method_source` (`'default'` = «Pagado» del celular sin método declarado) y los fiados
(`fiados`, enlazados a la venta por `fiados.source_sale_id` = `imported_workday_sales.source_sale_id`, mismo `device_id`).

## Qué muestra el PC

| Dónde | Qué |
|---|---|
| Informe por método (`reports/repository.rs::fetch_sales_by_payment_method`, `PaymentMethodChart`) | Agrupa por `(method, method_source)`. Lo `default` es una cuarta fila **«Pagado (sin método)»** (`unspecified: true`), en gris, **sin mezclarse con «Efectivo»**. La fila solo aparece si hubo cobros así: un informe de jornadas viejas es idéntico al de antes (3 filas). |
| Detalle de venta (Historial de ventas) | `credit_total` y `undeclared_payment_ids` en `SaleDetail`. Pagos sin método se rotulan «Pagado (sin método)»; con fiado, línea **«Pagado $X · Fiado $Y»**. |
| Factura/ticket (`billing/handlers.rs`, `ticket.rs`) | «FORMA DE PAGO» imprime «Pagado (sin metodo)» aparte del efectivo y, si hay fiado, «Pagado:» y «Fiado:» (sin «Cambio»). Una venta toda fiada también imprime el bloque. Sin fiado ni pagos sin método el ticket queda igual que antes. |
| Agenda de entregas (`agenda/service.rs::driver_deliveries`) | «Por cobrar» = total − pagado − **fiado activo** de la venta. Un fiado anulado (`voided`) vuelve a contar como deuda por cobrar. |
| Ventas del día del equipo (`DailySales`, `utils/workday.ts`) | `byMethod` ya no incluye lo sin método; hay un `undeclared` aparte y la tarjeta «Cómo pagaron» lo muestra como «Pagado (sin método)». |
| Comisión | **Sin cambios**: base = total de la venta (incluye lo fiado). |

## Decisión por defecto: cuadre de caja

> **Lo cobrado «sin método» NO entra a «efectivo esperado».** Se muestra en una línea aparte («Pagado (sin método)»).

Motivo: el cliente pudo pagar por transferencia o tarjeta; contarlo como efectivo haría aparecer faltantes falsos.
El fiado tampoco entra a la caja (los abonos sí, cuando se cobren). Si el negocio prefiere lo contrario, es un cambio
de una línea (`utils/workday.ts`, `computeWorkdayStats`: sumar `undeclared` a `byMethod.cash`) y del informe
(`fetch_sales_by_payment_method`: no separar por `method_source`).

Límite conocido: el PC no calcula hoy un «efectivo esperado» propio; `cash.closing_expected` lo calcula el celular
(con su propia etiqueta «Cobrado esperado»). Esta decisión rige para todo lo que el PC calcule o muestre por método.
Anular una venta (`sales/repository.rs::void_sale`) sigue devolviendo en efectivo la suma de pagos `cash`, incluidos
los sin método: no se tocó en este paso.

## Pruebas

- Rust: `tests/simple_payment_integration.rs` (pagada sin método, mixta, toda fiada, jornada vieja idéntica, fiado
  anulado, DTO viejo sin el campo nuevo) y pruebas unitarias de `billing/ticket.rs`.
- Frontend: `utils/salePayments.test.ts`, `components/reports/PaymentMethodChart.test.tsx`, `utils/workday.test.ts`.
