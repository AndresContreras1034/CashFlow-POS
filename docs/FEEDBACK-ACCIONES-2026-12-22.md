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
