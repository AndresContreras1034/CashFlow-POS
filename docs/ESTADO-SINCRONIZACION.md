# Estado de sincronización (PC)

Tarjeta nueva arriba de «Recepción de jornadas» (Trabajadores → Recepción de jornadas). Responde «¿está viajando todo?» con
semáforo y lenguaje claro. **Puro frontend**: no hay comandos Rust nuevos, migraciones ni cambios en el relé.

> **Nada de esto se ha visto en pantalla real.** Solo hay pruebas automáticas (utilidad pura + vista renderizada a texto).

## Dónde está el código
- `src/utils/syncHealth.ts` (+ `.test.ts`): `buildSyncOverview()` calcula semáforo, titular y textos; funciones puras.
- `src/components/workers/SyncHealthCard.tsx` (+ `.css`, `.test.tsx`): carga los datos y pinta (`SyncHealthView` es la vista pura).
- Cableado: `WorkdaySync.tsx` (prop nueva `onGoTo`) y `pages/Workers/Workers.tsx` (`onGoTo={setActiveSection}`).
- Tipos: campos **opcionales** añadidos a `RelayStatus` (`storageUsedRatio`, `storageBytes`) e `InventorySnapshot` (`snapshot_seq`, `generated_at`) para cuando el backend los entregue.

## Semáforo
Verde = bien · Ámbar = por revisar · Rojo = requiere atención · Gris = no se usa / sin datos. El titular es «Todo al día…» o «N cosas por revisar» (N = filas ámbar/rojas).

| Fila | Rojo | Ámbar |
|---|---|---|
| Drive | sin ciclo > 60 min o nunca; `lastError`; `lastPublishError` | ciclo > 15 min; archivos con error o rechazados; jornadas nuevas por traer |
| Relé | ilegibles (`unreadable` > 0); alerta `critical`; ciclo > 60 min; almacenamiento ≥ 90 % | alerta `warning`; error del relé; ≥ 80 % de consultas del día; almacenamiento ≥ 70 %; errores/nuevas |
| Inventario | `lastPublishError` | nunca publicado o > 36 h; productos sin código de barras |
| Vendedor | rechazos definitivos en una jornada | ventas por reintentar (jornada parcial), resultados/ediciones por decidir, sin jornadas, > 2 días laborables sin jornada |

## De dónde sale cada dato
| Dato | Fuente (ya existía) |
|---|---|
| Canal activo, último ciclo, errores, nuevas, procesadas, rechazadas, **ilegibles**, última publicación | `drive_sync_status` → `DriveStatus` (`lastCheckAt`, `errors`, `ready`, `processed`, `rejected`, `unreadable`, `lastPublish*`) |
| Alertas, consultas del día, último OK/error del relé | `relay_status` → `RelayStatus` (solo si `relayActive`) |
| Inventario: nº de productos, fecha, sin código | `export_inventory_snapshot` (el que ya carga `WorkdaySync`) |
| Última jornada por vendedor | jornadas recibidas (`state.imported`) |
| Ventas por resolver / jornadas parciales (reintentables) / rechazadas (definitivas) | `list_pending_workday_sales` (por `device_id`; si el vendedor no tiene jornadas, por nombre) |
| Resultados por resolver | `list_delivery_result_rejections` |
| Ediciones por decidir | `list_sale_edits {status:'open'}` |
| Botón «Revisar ahora» | el mismo `scanDrive` de la pantalla + recarga de lo anterior (`ActionButton`) |

Cada fila con algo pendiente trae un botón a la sección donde se resuelve: «Recepción de jornadas», «Ventas por resolver» (incluye «Resultados por resolver») o «Ediciones de ventas».

## Pendiente de backend (hoy se muestra «no disponible»)
1. **Capacidades que declara el PC** (`fiados`, `saleEdits`, `returnAttribution`, `regret`): son constantes en `agenda/capabilities.rs::current()` sin comando que las entregue a la pantalla. Pedir `get_pc_capabilities` (o incluirlas en `drive_sync_status`). La utilidad ya acepta el objeto (`capabilities`).
2. **Almacenamiento del relé** (`storage_used_ratio` / `storage_bytes`): `relay_status` no los trae. Con el campo, la barra y el aviso ≥ 70 % se activan solos (`storageUsedRatio`, `storageBytes` en `RelayStatus`).
3. **`snapshot_seq` / `generated_at` del inventario publicado**: solo van en el archivo publicado; `export_inventory_snapshot` (en vivo) no los trae. Pedir que `drive_sync_status` devuelva `lastPublishedSeq` y `lastPublishedAt` del inventario.
4. **Pendientes por canal**: `drive_sync_status` es único para Drive y relé; no separa «nuevas» por canal, así que la fila del relé repite `ready`/`errors` globales.
5. **Jornadas rechazadas por vendedor**: no hay lista de jornadas rechazadas (cuarentena) por vendedor; se infiere de las ventas por resolver no reintentables.
6. **Ediciones por vendedor sin celular vinculado** y resultados sin `worker_id` no se asignan a ninguna fila.
7. «Última jornada recibida» usa la fecha de la jornada, no la hora de recepción exacta.

## No probado
Pantalla real (tauri dev), colores en tema oscuro, comportamiento con relé real, ni cifras con datos reales.
