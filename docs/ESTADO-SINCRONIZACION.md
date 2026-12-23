# Estado de sincronización (celular)

Tarjeta nueva «Estado de sincronización» en la pantalla de sincronización del vendedor (`WorkerDayPanel`, justo arriba de «Relé»
y «Sincronización con Drive»). Arriba va un resumen de una línea: **«Todo al día»** o **«N cosas por revisar»** (N = renglones en
ámbar/rojo; «Por enviar» en azul es información, no problema). **Puro frontend**: no cambia la lógica de sincronización, ni Rust, ni
migraciones, ni el relé; solo lee lo que el celular ya guarda.

> **Nada de esto se ha visto en pantalla real ni en un celular.** Solo hay pruebas automáticas (utilidad pura + vista renderizada a texto).

## Dónde está el código
- `src/utils/syncSummary.ts` (+ `.test.ts`): `buildSyncSummary()` — función pura que calcula titular, tono y textos.
- `src/components/workers/SyncSummaryCard.tsx` (+ `.css`, `.test.tsx`): `SyncSummaryView` (vista pura), `useSyncSummary()` (lee los datos) y `SyncSummaryCard`.
- Cableado: una línea en `WorkerDayPanel.tsx`. El botón «Actualizar estado» solo vuelve a leer lo local (no sincroniza).

## Qué muestra y de dónde sale
| Renglón | Dato | Fuente (ya existía) |
|---|---|---|
| Inventario del PC | nº de productos, fecha `generated_on`, versión (`snapshot_seq`); vacío = rojo; ninguno = aviso | `loadSyncState()` → `lastInventoryProducts`, `lastInventoryGeneratedOn`, `lastSnapshotSeq` |
| Funciones que admite el PC | fiados, editar ventas ya enviadas, devoluciones atribuidas, arrepentimiento | `useCapabilities()` (agenda `capabilities`). Todo apagado = «ninguna declarada (PC antiguo o sin agenda)» |
| Por enviar | ventas y registros por enviar y cuándo saldrán; jornadas en cola; cola que ya falló = aviso | `pendingCounts()` + `sendWaitText()` (`sendSchedule`) + `loadQueue()` |
| Jornadas enviadas | confirmadas por el PC / sin confirmar / sin confirmar ≥ 3 días (aviso) | `listWorkdayExports({page:1,pageSize:1}).total` − `unconfirmedWorkdays()`; `staleWorkdays()` |
| Rechazadas por el PC | nº de jornadas, reenvíos hechos, las que ya no se reenvían (≥ `MAX_PC_REJECTIONS`) | `loadSyncState().rejections` y `rejectionTimes` |
| Entregas rechazadas por el PC | cuántas | `loadRejectedDeliveries()` (`deliveryResultStates` de la agenda) |
| Agenda del PC | entradas dañadas omitidas / sobrantes / error de lectura | `loadAgendaQuality()`, `loadAgendaStatus()` |
| Vendedor en el PC | «El PC no tiene un vendedor con tu ID» (rojo) | `state.notOnPc` |
| Avisos | último error, error de bajada, error de avances, alertas de vinculación/relé | `lastError`, `lastDownloadError`, `lastAdvanceError`, `useSyncAlerts()` |

## Pendiente de backend / límites (hoy se muestra «no disponible» o se omite)
1. **Capacidades «desconocidas» vs «apagadas»**: el hook entrega todo apagado mientras lee o si el PC no las declara; no se distingue «no sé» de «PC viejo». Sería útil que `getCapabilities` devolviera también `at` (ya se guarda) o `null` si nunca llegó.
2. **Nada dice cuántas jornadas el PC *rechazó para siempre* en total**: solo las que siguen sin confirmar (`rejections`).
3. **«Enviadas» exactas**: no hay contador de jornadas subidas con éxito; se muestra confirmadas (en el PC) y sin confirmar.
4. **Hora del último mensaje del PC en el relé** y el estado de almacenamiento del relé (`storage_used_ratio`): el relé no los expone al celular; no se muestran.
5. El texto «entradas de agenda» omitidas solo refleja la **última** agenda buena.

## No probado
Pantalla real/APK, temas, tamaños de letra grandes, ni cifras con datos reales de un vendedor.
