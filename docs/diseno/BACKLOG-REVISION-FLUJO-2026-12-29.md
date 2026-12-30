# Revisión de flujo: tendero y dueño (2026-12-29, auditado)

Base: PC `origin/feat/pc-integracion` (ccf33be); celular `movil-dulceria` (e2fc8e3).
Todo **leído en el código**; nada visto en pantalla ni ejecutado. No repite `BACKLOG-PENDIENTE-2026-12-29.md`.
M = `CashFlow-POS-movil-dulceria/src`, P = PC.

## Antes del piloto
| ID | Qué | Evidencia | Efecto | Esfuerzo |
|---|---|---|---|---|
| D4 | Devolver mercancía fiada no reduce la deuda (confirmado): solo la ajustan anular la venta o editarla; «devolución de dinero» de una venta fiada no avisa | P `modules/fiados/service.rs:164-180`, `modules/returns/repository.rs:291-506`, `seller_reports/money.rs:203-340` | Al tendero se le cobra lo que ya devolvió | M |
| R2 | El stock puede volver dos veces: informe validado y además devolución registrada a mano | P `modules/returns/repository.rs:338-348,434`, `seller_reports/validation.rs:137-170` | Inventario inflado | S |
| R1 | Lo dañado o vencido vuelve al stock vendible al validar el informe | P `seller_reports/validation.rs:338-367`, `pages/Returns/SellerReportsPanel.tsx:540-558` | Se vuelve a vender mercancía mala | S-M |
| D1 | (un celular nuevo arranca además sin fiados) La deuda que ve el vendedor sale solo de datos del celular: abonos o anulaciones hechos en el PC no le llegan | M `db/creditsDb.ts:70-77`; P `workday_import/open_credit.rs:8` (apagada y sin importes) | Puede cobrarle dos veces al tendero | por estimar |
| D2 | No hay cuadre de efectivo por vendedor: el celular envía siempre `cash: null` y el reporte del PC dirá «Sin cierres» | M `utils/mobileWorkday.ts:405`, `utils/myDay.ts:55`; P `src/pages/Reports/views/CollectionsView.tsx:204` | El dueño no puede comprobar cuánto debe entregar cada vendedor | M |
| D3 | Todo abono se registra como efectivo | M `db/creditsDb.ts:93,101` | Una transferencia infla el efectivo esperado | S |
| F1 | La factura no muestra la deuda total. El texto solo da el fiado de esa venta, sin abonos posteriores; el PDF no menciona fiado ni saldo | M `utils/whatsappShare.ts:134-142`, `utils/salesHistoryInvoice.ts:63-119`, `utils/workdayInvoicePdf.ts` | El tendero no sabe cuánto debe | S-M |
| F2 | El abono no genera comprobante | M `pages/Fiados/Fiados.tsx:72-76`, `components/sales/StoreDebt.tsx:59-66` | Paga y no le queda constancia | S-M |
| T1 | El teléfono guardado en una tienda que vino del PC se pierde con el siguiente inventario | M `utils/mobileWorkday.ts:364-365`, `db/mobileDb.ts:1951` | Hay que volver a pedírselo | S-M |

## Durante el piloto
| ID | Qué | Evidencia | Efecto | Esfuerzo |
|---|---|---|---|---|
| E1 | «No entregado» no genera pendiente en «Por hacer» | P `src/utils/todoInbox.ts` | Stock fuera y venta cobrada o fiada sin que el dueño lo note | S-M |
| NOM1 | No se vio ajuste de comisión para una venta que llega tras liquidar (ya en `BACKLOG-GRANDE` §22) | P `modules/payroll/service.rs:627-682` | El vendedor pierde comisión | M |
| V1 | «Deshacer venta» suele durar menos de 5 min: se bloquea cuando la venta se sella (2 min de inactividad o al pasar la app a segundo plano, p. ej. abrir WhatsApp) | M `utils/undoSale.ts:42`, `utils/sendSchedule.ts:9`, `components/workers/SyncFolderCard.tsx:31-35` | El vendedor cree que puede corregir y ya no | S-M |
| V2 | El vendedor no puede anular un abono mal digitado; la anulación en el PC no vuelve al celular | P `src/pages/Fiados/Fiados.tsx:440`; ver D1 | Deuda errada en el celular | M |
| F3 | El tendero no recibe comprobante de devolución ni de entrega (el «Compartir» de devolución es un aviso para la oficina, sin valores) | M `utils/returnReports.ts:303-316`, `components/informes/DeliveryActions.tsx` | No sabe qué se le reconoció ni qué falta por entregar | M |

## Después
| ID | Qué | Evidencia | Esfuerzo |
|---|---|---|---|
| W1 | Abono repartido entre varios fiados sin atomicidad. Si falla y se reescribe el monto completo, abona de más | M `utils/storeDebt.ts:105-116` | M |
| W2 | Menú del PC con 13 entradas al mismo nivel | P `src/utils/shortcuts.ts:3-17` | S |

## Posible sobrediseño (opinable, no quitar sin decidir)
- Elegir barra inferior o lateral en el celular (M `components/layout/NavModeSetting.tsx`).
- «Auditoría» en el menú principal del PC (P `src/utils/shortcuts.ts:15`).
- Dos transportes (Drive y relé): **incierto**; según `BACKLOG-GRANDE` H-14 hoy no se puede quitar Drive (no reverificado).

## Lo que se ve bien
- Cobro que empieza por el fiado más viejo y bandeja «Por hacer» (revisión superficial de esta última).
- El vendedor solo ve Pagado / Fiado; tarjeta, pagos múltiples y cortesía no aparecen en el celular.

## Descartado en la auditoría
- «La factura no distingue presentación»: falso; el nombre ya incluye atributos y presentación (P `workday_import/snapshot.rs:55-68`).

## Documentos atrasados
- ADM-09 (abono por cliente) ya existe (P `src/pages/Fiados/Fiados.tsx:279-287`).
- El estimado de devolución fraccionada ya se alineó (commit `93c5199` del celular).
