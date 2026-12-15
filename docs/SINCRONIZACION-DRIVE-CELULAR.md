# Sincronización por Drive: lado celular

Complemento del archivo firmado de jornada (`src/utils/signedWorkday.ts`, rama del PC: `docs/FIRMA-JORNADAS.md`). Sin servidor: el PC lee y escribe la carpeta `CashFlow-Sync` con Drive para escritorio; el celular lo hace con la app de Drive de Android.

## Carpeta

```
CashFlow-Sync/
  jornadas/<vendedor_id>/Jornada_<vendedor_id>_<AAAA-MM-DD>_<8 del export_id>.json
  inventario/Inventario_*.json
  inventario/por_vendedor/<vendedor_id>/Inventario_*.json   (opcional, tiene prioridad)
  inventario/Configuracion_*.json  (o por_vendedor/<id>/ o configuracion/<id>/)
```

- `vendedor_id` es `worker.id` del `Configuracion_*.json`. Si trae caracteres fuera de `A-Z a-z 0-9 . _ -` se cambian por `_` (el PC debe aplicar la misma regla al buscar la carpeta).
- Subida: un archivo por cierre de jornada; contenido = el envoltorio firmado de siempre (un solo `WorkdayExport` por archivo), sin cambios. Se escribe como `<nombre>.json.part` y se renombra al final; el PC ignora lo que no termine en `.json`. El mismo `export_id` da el mismo nombre: si ya existe, no se pisa (reenviar es seguro).
- Bajada: al abrir la app y al volver la red se toma el `Inventario_*.json` más reciente (por fecha de la carpeta, luego por nombre) y el `Configuracion_*.json` más reciente cuyo `worker.id` sea el propio. El inventario pasa por el mismo `applyInventory` de siempre (incluye tiendas de ruta) y se omite si su `snapshot_id` ya es el actual. Sin red o con un archivo dañado la app sigue con el último inventario.

## Mecanismo

Storage Access Framework, sin OAuth: `ACTION_OPEN_DOCUMENT_TREE` + `takePersistableUriPermission`. La app está hecha con Tauri 2 (móvil), así que se agregó un plugin propio de Android:

- `src-tauri/gen/android/app/src/main/java/com/toonk/pos/SyncFolderPlugin.kt`: elegir carpeta, listar, leer y escribir (`.part` y renombrado) con `DocumentsContract`.
- `src-tauri/src/sync_folder.rs`: comando `sync_folder` que solo reenvía órdenes permitidas al plugin.
- `src/utils/driveSync.ts` (nombres, cola, reintentos, descarga; sin dependencias nativas, con pruebas) y `src/services/driveSync.service.ts` (puente y orquestación).
- Pantalla Jornada: tarjeta «Carpeta de sincronización» (elegir, estado, última subida y bajada, pendientes, «Sincronizar ahora», dejar de usar).

Si la carpeta elegida contiene una subcarpeta `CashFlow-Sync`, se trabaja dentro de ella; si no, la elegida es la raíz.

## Cola y reintentos

Al cerrar la jornada cada día queda en cola (`localStorage`, solo `export_id`, nombre y vendedor) y se intenta subir de inmediato. El contenido se vuelve a generar y firmar desde lo guardado en cada intento, así la cola es liviana. Si falla (sin red, permiso revocado): se conserva, se cuenta el intento y los reintentos automáticos esperan 30 s, 1 min, 2 min… hasta 1 h. Se reintenta al abrir la app, al volver la red (`online`) y con «Sincronizar ahora» (ignora la espera). El envío manual (guardar o compartir el archivo) no cambia y es el respaldo.

## Limitaciones conocidas

- El proveedor de Drive en SAF puede no soportar renombrar: en ese caso el plugin escribe el nombre final y borra el `.part`, y hay una ventana corta en la que el PC podría ver el archivo a medias. El PC debe validar JSON y firma y reintentar si falla.
- Offline, Drive puede aceptar la escritura y subirla después; la app lo cuenta como subido aunque aún no haya llegado al PC. La confirmación real sigue siendo la del PC.
- La ubicación exacta del `Configuracion_*.json` no estaba fijada: se busca en las tres rutas de arriba.
- No se verificó en un dispositivo real (ver el reporte de la entrega).
