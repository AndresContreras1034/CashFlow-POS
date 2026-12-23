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

## Segunda pasada (rama feat/movil-feedback2)
Cubiertas con `ActionButton` (carga «…ando», ✓/error con motivo, sonido, bloqueo de doble clic) o, donde el botón desaparece al terminar, con el resultado + sonido dados en el propio handler:
| Acción | Archivo | Resultado que se ve |
|---|---|---|
| Compartir informe de devolución | `informes/ReturnsSection.tsx` | «Informe compartido» / «Texto copiado…» / error si no se pudo |
| Eliminar informe (con confirmación nueva `ui/ConfirmActionButton.tsx`: cancelar no ejecuta ni dice «Listo») | `ReturnsSection.tsx` | «Informe de <tienda> eliminado.» |
| Importar jornada | `workers/WorkdaysPanel.tsx` | «Importando…», luego el panel de resultado + sonido (éxito, o error si hubo rechazos) |
| Descargar facturas (3 botones) | `WorkdaysPanel.tsx` | «3 facturas guardadas en un PDF.» / «Guardado cancelado» / error del PDF |
| Asignar/cambiar cliente | `SalesHistory.tsx` | «Cliente asignado: <nombre>» / «Venta dejada como consumidor final» |
| Reimprimir (COPIA) | `SalesHistory.tsx` | «Copia de la venta #N enviada a la impresora» / error |
| «Ya salí» | `sales/StorePicker.tsx` | «Saliste de <tienda>: con venta / sin venta.» |
| Retomar venta en espera | `pages/Sales/Sales.tsx` | «Venta en espera cargada: N producto(s)» / aviso de vaciar el carrito |
| Imprimir ticket (solo PC) | `Sales.tsx` | «Ticket de la venta #N enviado a la impresora» / error |
| «Olvidé mi PIN: ya lo autorizó el administrador» | `workers/LoginGate.tsx` | «El administrador lo autorizó: crea tu nuevo PIN.» / «todavía no lo ha autorizado» / error. También suena al recuperar con archivo de configuración |
| Cerrar sesión (menú) | `auth/UserMenu.tsx` | «Cerrando sesión…»; error con motivo si falla |
| Cerrar sesión (avatar del celular) | `layout/MobileLayout.tsx` (+css) | botón deshabilitado/ocupado; si falla, aviso con «Reintentar» |
| Importar mis informes (input de archivo) | `workers/WorkerMobilePortal.tsx` | «Importando informes…», «N informe(s) propios importados» y sonido |
| Probar aviso del celular | `layout/PhoneNotifications.tsx` | «Enviado…» / «Android lo bloqueó…» (error) |

## Sin cubrir, con motivo
- `LinkCodeForm` «Pegar»: instantáneo; el texto aparece en el campo y el error ya se muestra.
- `Developer.tsx` (refrescar/copiar) y `tour/*` (iniciar recorrido): pantallas de desarrollo/ayuda; el resultado es inmediato y visible (se abre el recorrido). Sin riesgo de «no sé si pasó».
- `Stocktake.tsx:335` «Aceptar»: solo cierra un diálogo.
- Pantallas de PC/administración (no están en el celular; mismo patrón aplicable cuando se toquen): `BackupRecipients`, `RestoreModal`, `SecretField`, `DiagnosticsButton`, `ConnectionWizard`, `CustomerDetail`, `CommercialEventsSettings`, `MonitoringPanel`, `UsersSettings`, `AiAdvisorSettings`, `AiAdviceCard`, `AuditDetail`, `UpdatePanel`, y los de proveedores/compras (`Purchase*`, `Supplier*`). Varias ya muestran «Guardando…»/mensaje propio; no se tocaron para no cambiar lógica ni chocar con otros agentes.
- Panel Fiados: lo hace otro agente.
- Nota: en botones que desaparecen al terminar (Eliminar, Ya salí, Retomar, Asignar, PIN) el sonido lo da el handler con `playFeedback`, porque el controlador de `useAction` no avisa tras desmontarse.

## No probado
Nada visto ni oído en un dispositivo real (tonos, vibración, layout del botón/mensaje en las tarjetas). Las pruebas automáticas no usan DOM: cubren el controlador, los tonos con WebAudio simulado y el HTML de cada estado (`ConfirmActionButton.test.tsx` añade el marcado/resultados de la segunda pasada). Tampoco se probó en pantalla el cambio de los botones de WorkdaysPanel (`workers-link-button`) a `ActionButton`: el espaciado del anillo puede necesitar ajuste.
