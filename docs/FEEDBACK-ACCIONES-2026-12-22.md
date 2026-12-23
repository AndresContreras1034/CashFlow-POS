# Feedback de acciones en el celular — 2026-12-22

Problema: «Le doy a sincronizar pero no sale nada… no sé si se está haciendo o no».

## Mecanismo único
- `src/utils/actionRunner.ts`: `runAction` (pending → success | error, mínimo 500 ms visible) y `createActionController` (sin doble clic, no cambia estado tras desmontar, el éxito se quita solo a los 6 s, el error no).
- `src/hooks/useAction.ts`: hook React sobre el controlador.
- `src/components/ui/ActionButton.tsx` (+ `.css`): `ActionButton` (con estado) y `ActionButtonView` (solo pintura). Botón deshabilitado + anillo + texto «Sincronizando…», ✓ + mensaje de resultado en región `aria-live`, error con `role="alert"` y botón «Reintentar». `prefers-reduced-motion`: sin animación del anillo.
- `src/utils/actionFeedback.ts`: tonos WebAudio cortos (éxito suave ascendente, error grave doble) y `navigator.vibrate`; ajuste «Sonidos y vibración: Activados / Silencio» (por defecto activado, clave `cashflow.mobile.feedbackSound` en el mismo almacenamiento local `mobileStorage`) en `components/layout/FeedbackSoundSetting.tsx`, puesto junto al de la barra de navegación. El audio se despierta (`primeFeedback`) dentro del toque del usuario; cada resultado suena una sola vez, sin bucles; sin WebAudio/vibrate no hace nada.
- Una acción puede devolver un texto (éxito), `{ message, failed: true }` (fallo sin excepción) o lanzar (error).

## Cubiertas con ActionButton completo (carga + resultado + sonido + reintento)
| Acción | Archivo |
|---|---|
| Sincronizar ahora (Drive) | `components/workers/SyncFolderCard.tsx` |
| Conectar con Drive / Desconectar | `SyncFolderCard.tsx` |
| «Soy <nombre>» / «Usar este vendedor» (vincular con el PC) | `SyncFolderCard.tsx` |
| Reenviar jornada rechazada (si no reenvía nada, queda como error) | `SyncFolderCard.tsx` |
| Sincronizar ahora (relé) / Probar conexión / Vincular (alta 8 letras) / Olvidar el relé | `components/workers/SyncTransportCard.tsx` |
| Elegir transporte (Ambos/Drive/Relé) | `SyncTransportCard.tsx` (mensaje a nivel de tarjeta, sin región por botón) |
| «Enviar ahora» del aviso de sincronización (antes tragaba el error) | `components/workers/SyncAlerts.tsx` |
| Enviar jornada (compartir por WhatsApp/correo) | `components/workers/WorkerDayPanel.tsx` |
| Guardar respaldo / Restaurar respaldo (con reintento) | `components/workers/MobileBackupCard.tsx` |
| Compartir PDF por WhatsApp | `components/sales/ShareInvoiceWhatsapp.tsx` |
| Exportar mis informes | `components/workers/WorkerMobilePortal.tsx` |

## Cubiertas parcialmente (ya tenían «Guardando…»/mensaje; ahora suman sonido/vibración y ✓ donde cabía; sin ActionButton para no tocar la lógica)
- Vincular con código (`LinkCodeForm.tsx`): suena éxito/error, ✓ en el resultado.
- Confirmar venta (`pages/Sales/Sales.tsx`, solo 3 líneas en `handleConfirmSale`).
- Anular / devolver venta y descargar PDF (`pages/SalesHistory/SalesHistory.tsx`).
- Guardar edición de venta (`pages/SalesHistory/SaleEditor.tsx`, solo sonido).
- Guardar informe de devolución (`components/informes/ReturnsSection.tsx`) y guardar entrega (`DeliveryActions.tsx`, solo sonido; sin mensaje de resultado nuevo).
- Cargar inventario desde archivo (`WorkerDayPanel.tsx`): sonido, mensaje ya existía.

## Huella / Aceptar / Rechazar
En el celular actual no hay botón «Aceptar huella»: la vinculación es con el código y la huella solo se muestra como dato (`SyncTransportCard`). Aceptar/rechazar la huella ocurre en el PC (fuera de alcance). El único «Aceptar» del celular (`Stocktake.tsx:335`) solo cierra un diálogo.

## Faltan (handlers asíncronos sin estado de carga/resultado propio)
Celular / compartidos:
- `ReturnsSection.tsx`: «Compartir» (:183, solo mensaje) y «Eliminar» (:189).
- `WorkdaysPanel.tsx`: importar jornada (:347), descargar facturas (:568, :594, :619).
- `SalesHistory.tsx`: «Asignar cliente» (:718), imprimir (:631, tiene estado `printing` pero sin sonido).
- `components/sales/StorePicker.tsx:79` («Ya salí»), `sales/…resumeHeldSale` (Sales.tsx:925).
- `LoginGate.tsx:166` (pedir al administrador), `UserMenu.tsx:33` y `MobileLayout.tsx:55` (cerrar sesión).
- `WorkerMobilePortal.tsx`: importar informes (input de archivo).
- `Developer.tsx` (:155, :163), `tour/*`.
Pantallas de PC/administración (no prioritarias en el celular; mismo patrón aplicable): `BackupRecipients`, `RestoreModal`, `SecretField`, `DiagnosticsButton`, `CustomerDetail`, `CommercialEventsSettings`, `MonitoringPanel`, `UsersSettings`, `PurchaseItemPicker`, `PurchasePanel`, `PurchaseLineRow`, `PurchasePdfDialog`, `PurchaseReceiveDialog`, `SupplierCategoriesTab`, `SupplierCsvButton`, `SupplierDetail`, `SupplierLinkPicker`, `SupplierProductsTab`, `UpdatePanel`, `AiAdviceCard`, `AuditDetail`.

## No probado
Nada visto ni oído en un dispositivo real (tonos, vibración, layout del botón/mensaje en las tarjetas). Las pruebas automáticas no usan DOM: cubren el controlador, los tonos con WebAudio simulado y el HTML de cada estado.
