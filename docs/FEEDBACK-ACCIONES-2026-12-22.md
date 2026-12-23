# Feedback de acciones (PC) — barrido 2026-12-22

Rama `feat/pc-feedback`. Mecanismo único:

- `src/utils/actionRunner.ts` (lógica pura: idle → pending → success | error, mínimo 500 ms, sin doble clic, el éxito se oculta a los 6 s, el error NO).
- `src/hooks/useAction.ts` (hook) y `src/components/ui/ActionButton.tsx` (+ `ActionStatus`, `ActionSpinner`, CSS en rem; respeta `prefers-reduced-motion`; mensajes en `aria-live`).
- `src/utils/sound.ts`: tonos cortos WebAudio (éxito suave, error grave); ajuste «Sonidos: Activados / Silencio» en Ajustes → Apariencia (`SoundSettings`), clave `cashflow-pos-sounds`, por defecto activado.

Convención para handlers nuevos: que **devuelvan el texto del resultado** y **lancen** si fallan; envolverlos con `<ActionButton action={…}>` o `useAction().run(…)`.

## Cubiertos (mensaje de resultado + bloqueo + animación + sonido)

| Acción | Archivo |
|---|---|
| Revisar ahora (Drive/relé) → «N jornada(s) nueva(s)» / «Sin novedades» | `workers/DriveSyncPanel.tsx` |
| Sincronizar ahora (publicar inventario + revisar) | `workers/DriveSyncPanel.tsx` |
| Traer de Drive / Traer jornadas | `DriveSyncPanel.tsx` + `WorkdaySync.loadFromDrive` |
| Probar conexión, Guardar conexión, Quitar conexión, Exigir firma, Limpiar ahora, horario de publicación | `DriveSyncPanel.tsx` |
| Aceptar este celular / Vincular este celular (huella) en la revisión de importación | `workers/WorkdaySync.tsx` |
| Aceptar este celular (aviso automático) | `layout/AutoImport.tsx` |
| Agregar N jornada(s) (importar jornada) | `workers/WorkdaySync.tsx` (`confirm`) |
| Descargar inventario (JSON) | `workers/WorkdaySync.tsx` |
| Celulares vinculados: revocar, exigir firma | `workers/WorkdayDevices.tsx` |
| Relé: probar, guardar dirección, registrar PC, transporte, invitaciones (crear/revocar), código corto, revocar celular, rotar claves, quitar relé, «Entendido» | `settings/SyncSettings.tsx` |
| Reintentar / descartar venta pendiente | `workers/PendingSales.tsx` |
| Guardar ajustes (spinner + sonido; el mensaje ya era toast) | `pages/Settings/Settings.tsx` |
| Backup: hacer ahora, guardar ajustes de backup, restaurar (spinner + sonido; toasts/avisos ya existentes) | `backup/BackupSettingsForm.tsx`, `BackupAlertBanner.tsx`, `RestoreModal.tsx` |
| Buscar actualizaciones / error de instalación (sonido + spinner) | `updates/UpdatePanel.tsx` |
| Anular venta / devolución desde historial (mensaje «Venta #N anulada») | `pages/SalesHistory/SalesHistory.tsx` |
| Anular devolución | `pages/Returns/ReturnDetailModal.tsx` |
| Registrar devolución (spinner + sonido) | `pages/Returns/NewReturnModal.tsx` |

## Parciales (ya tenían «ocupado» y/o aviso, sin mensaje de resultado/sonido nuevo)

- Cargar archivos a mano en Sincronización (`WorkdaySync.readFiles`): solo estado «leyendo».
- Copiar código de vinculación (`SyncSettings.copyInvitation`): el botón dice «Copiado».
- Instalar actualización (`UpdatePanel.install`): muestra pasos de progreso; sin sonido de éxito (la app se reinicia).
- Destinatarios de backup, espejo de backup, tarea programada, SecretField: usan toasts, sin spinner ni sonido.

## Faltan (no se tocaron)

- «Publicar versión»: no se encontró ninguna acción con ese nombre en el frontend del PC; si es del flujo de instalador/Rust queda fuera.
- Inventario, VariantForm, Presentaciones, ProductForm, StockMoveForm, ImportInventoryModal, LabelPrintForm, CategoryManager (los tocan otros agentes).
- Proveedores/compras (`components/suppliers/*`), Clientes (`components/customers/*`), Deudas (`components/debts/*`), Entregas (`pages/Deliveries/*`), Nómina y cierre semanal (`workers/Payroll.tsx`, `WeeklyClose.tsx`), Equipo (`TeamCards`, `Workers.persist/submitWorker`), Informes de vendedor (`SellerReportsPanel`), exportaciones CSV/PDF, usuarios/licencia/AuthGate, DbSetupGate, ajustes de IA y eventos comerciales, Developer.

Todos esos usan toasts o texto de estado propios; migrarlos es mecánico con el patrón de arriba.


---

# Segunda pasada — rama `feat/pc-feedback2` (2026-12-23)

Mecanismo añadido (todo probado con vitest, sin DOM real):

- `ActionButton`: prop `beforeRun` (confirmación previa; si se cancela no corre nada). `ActionStatus`: prop `pendingText` (spinner + texto mientras trabaja).
- `actionRunner`: resultado `{ message, silent: true }` = «cancelado por el usuario» (se muestra el texto, sin sonido de éxito); opción `soundOnUnmount` para diálogos que se cierran al terminar bien (el sonido suena aunque el componente ya no exista).
- **Toast con sonido**: `Toast` reproduce el tono de éxito/error al aparecer (`playToastSound`, respeta Ajustes → Sonidos; no repite si el botón acaba de sonar, ventana 800 ms; «info»/«warning» no suenan). Con esto toda acción que ya avisaba por toast (inventario, productos, variantes, movimientos de stock, importación, categorías, etiquetas, ajustes IA/eventos, usuarios, destinatarios, espejo, tarea programada…) ahora también suena.

## Cubiertos en esta pasada

| Área | Acciones | Archivo | Cómo |
|---|---|---|---|
| Nómina | Cerrar liquidación (con confirmación), Descargar PDF, Exportar CSV, Guardar reglas, Guardar condiciones por persona, Marcar pagada, Exportar historial | `workers/Payroll.tsx` | ActionButton / useAction + mensaje de resultado |
| Cierre semanal | PDF / CSV | `workers/WeeklyClose.tsx` | ActionButton |
| Ventas del día (trabajadores) | PDF de facturas | `workers/DailySales.tsx` | useAction + banner |
| Equipo | Crear/editar trabajador, ausencias, reasignar tienda, eliminar/dar de baja | `pages/Workers/Workers.tsx`, `workers/TeamCards.tsx` | useAction + banner |
| Fiados | Registrar abono, anular abono, anular fiado, nuevo fiado, exportar CSV | `pages/Fiados/Fiados.tsx` | useAction / ActionButton |
| Deudas | Registrar deuda/editar, registrar pago, anular deuda, anular pago | `debts/DebtForm.tsx`, `PaymentForm.tsx`, `DebtDetail.tsx` | useAction (+ clave de idempotencia intacta) |
| Clientes | Guardar/editar cliente, activar/desactivar, unificar municipios | `customers/CustomerForm.tsx`, `CustomerDetail.tsx`, `UnifyMunicipalities.tsx` | useAction |
| Entregas | Crear/editar entregador, activar/desactivar, crear/activar/borrar ruta, tiendas de ruta, programar/quitar entrega, agenda (guardar día, copiar, vincular entregador) | `pages/Deliveries/Deliveries.tsx`, `AgendaTab.tsx` | useAction + banner |
| Informes | Exportar CSV (todas las pestañas) | `reports/ReportCsvButton.tsx` | ActionButton |
| Devoluciones | Exportar CSV/PDF | `pages/Returns/Returns.tsx` | spinner + sonido (el aviso ya existía) |
| Backup | Destinatarios (añadir/actualizar/quitar con toast de éxito, correo de prueba), espejo, tarea programada, SecretField | `backup/*` | spinner + toast (ahora con sonido) |
| Spinner en botón ya ocupado | Producto, variante, presentación, movimiento de stock, etiquetas, faltantes, importación de inventario, eventos comerciales, usuarios (crear/restablecer), login, crear administrador, licencia, DbSetup | varios | `ActionSpinner` en el texto; resultado por toast existente (con sonido) |

## Verificadas (sin cambios)

- `SaleEditsPanel` (aplicar/rechazar), compras/proveedor (`suppliers/*`): ya usan ActionButton/useAction; no se tocaron.
- `SellerReportsPanel`: no se tocó.

## Siguen fuera (motivo)

- Proveedores/compras (`components/suppliers/*`, `pages/Suppliers`, `pages/SupplierPurchases`): excluidos por instrucción (recién rehechos).
- «Cobrar» en el PC: no existe pantalla de cobro en el PC (no hay POS en `src/pages`); las ventas llegan del celular. Anular/devolver ya estaban cubiertos.
- Inventario (`pages/Inventory`, `ProductDetail`): guardan con toast + «Guardando…» + (ahora) sonido y spinner en el botón; no se migraron a `useAction` para no tocar la lógica de esas páginas.
- Developer (refrescar salud, copiar, limpiar historial), ajustes del asesor de IA y generar consejo (`AiAdviceCard`), Audit: son diagnóstico/IA, no cambian dinero ni datos del negocio; mantienen su estado propio.
- Gates de inicio (login, licencia, DbSetup): solo spinner; sin sonido (la ventana principal aún no existe y sus errores se muestran en el propio formulario).
