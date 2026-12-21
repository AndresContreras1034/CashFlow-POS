# Sincronización por carpeta de Google Drive (contrato PC - celular)

El PC y los celulares intercambian archivos JSON por una carpeta de Google Drive. El PC habla con ella por **conexión directa** (HTTPS) con un script de Apps Script del negocio (`docs/drive-script/Codigo.gs`); no necesita Drive para escritorio. La dirección del script se guarda en la base y la clave solo en el Administrador de credenciales de Windows. La app nunca importa sola; «Traer de Drive» abre la misma vista previa «Revisa antes de agregar» y exige confirmación.

## Raíz y estructura

La raíz se elige con el selector de carpeta (Trabajadores > Recepción de jornadas > Google Drive). Puede ser la carpeta elegida (se crea `CashFlow-Sync` dentro) o una carpeta que ya se llame `CashFlow-Sync`.

```
CashFlow-Sync/
  jornadas/<vendedor_id>/Jornada_<vendedor_id>_<YYYY-MM-DD>_<huella>.json   (celular -> PC)
  inventario/                       Inventario_*.json (PC -> celular)
  inventario/por_vendedor/<id>/     opcional, por vendedor
  configuracion/<id>/               Configuracion_*.json (PC -> celular, preferida)
  jornadas/<vendedor_id>/Perfil_<vendedor_id>.json   (celular -> PC; el PC lo ignora, no es una jornada)
  procesadas/<vendedor_id>/<YYYY-MM>/   jornadas ya recibidas
  rechazadas/<vendedor_id>/             rechazos definitivos + <archivo>.motivo.txt
```

`vendedor_id`: el celular cambia por `_` todo carácter fuera de `A-Za-z0-9._-`, en carpeta y nombre. El PC aplica la misma regla (`vendor_folder`) al publicar y solo acepta carpetas que cumplan `A-Za-z0-9._-` (sin `..`, sin `/`, `\` ni nombre que empiece por punto).

## Lo que hace el celular

- Primer uso sin archivo de configuración: el vendedor escribe su nombre y elige la carpeta de Drive. El celular toma el siguiente ID libre (`V001`, `V002`…) mirando `jornadas/` y lo reserva creando `jornadas/<ID>/Perfil_<ID>.json` (`{format, id, name}`). Si ya hay un perfil con el mismo nombre, reutiliza ese ID. El PC registra al vendedor (ID + nombre) al importar su primera jornada. `Perfil_*.json` se ignora en el escáner (`scanner.rs`); un PC anterior a este cambio lo mostraría como archivo inválido.

- Sube `Jornada_<id>_<fecha>_<huella del export_id>.json` escrita como `.json.part` y renombrada. Si el proveedor no renombra, escribe el nombre final y borra el `.part`: hay una ventana con archivo a medias.
- Puede firmar la jornada (ver `FIRMA-JORNADAS.md`); con firma el PC valida origen y vincula el celular.

## Lo que hace el PC

- Escáner en segundo plano: arranque + 30 s, cada 5 min, y al abrir Trabajadores / «Revisar ahora».
- Solo mira `jornadas/<vendedor>/*.json`. Ignora `.part`, `.tmp`, `.crdownload`, ocultos y todo lo que no termine exactamente en `.json`. Tope 8 MB.
- Descarta archivos «solo en línea» (placeholders de Drive) hasta que se descarguen.
- Quietud: un archivo se toma cuando su tamaño y fecha de modificación no cambiaron durante un ciclo completo.
- Un archivo que no parsea como JSON no se registra ni se rechaza: se reintenta; tras 3 ciclos estables rotos se entrega para que la vista previa lo marque inválido.
- Se copia a `%LOCALAPPDATA%/CashFlow/drive-inbox` y se avisa con el evento `drive-sync:new`. Se ignora un SHA-256 ya procesado.
- Idempotencia de importación: la de siempre por `(device_id, export_id)`; la tabla `drive_sync_files` solo evita reentregar el mismo contenido.

### Resultado tras confirmar

| Resultado | Qué pasa con el archivo |
|---|---|
| Jornada recibida (nueva, ya importada, o con rechazos no reintentables) | se mueve a `procesadas/<vendedor>/<YYYY-MM>/` |
| Rechazo definitivo (JSON inválido, firma rechazada, `export_id` reutilizado) | se mueve a `rechazadas/<vendedor>/` con `.motivo.txt` |
| Error de red/base o ventas reintentables | no se mueve; queda en error y se reintenta |
| Cancelar la vista previa | sin cambios |

Mover = copiar, verificar SHA-256 y borrar el origen; si la copia falla no se borra. Cada movimiento se audita (módulo Importación). Si el archivo cambió desde que se revisó, no se mueve.

## Publicación del PC hacia los celulares (fase 3)

Servicio `drive_sync/publish.rs`. Toda escritura es atómica (`.tmp` y renombrar).

```
inventario/Inventario_<YYYY-MM-DD_HH-mm>.json                  general (todas las tiendas)
inventario/por_vendedor/<id>/Inventario_<...>.json             solo las tiendas de ese vendedor
inventario/archivo/  e  inventario/archivo/<id>/               fuera de la retención
configuracion/<id>/Configuracion_<YYYY-MM-DD>_<slug>.json      igual que buildWorkerSetup, sin claves
configuracion/<id>/archivo/
```

- Contenido: el mismo `inventory_snapshot` que «Descargar inventario» (con `snapshot_id`). El archivo por vendedor filtra `route_stores` por `vendor_folder(worker_id)`; `applied_shift_ids` (jornadas completas), `partial_shift_ids` (recibidas con ventas fuera) y `unapplied_sale_ids` (esas ventas) permiten al celular no descontar dos veces. PC y celular deben actualizarse juntos.
- Solo se escribe si cambió el hash del contenido (sin `generated_on`), o si el archivo publicado ya no está en la carpeta. El último hash por destino queda en `drive_publish_targets`.
- Retención: se conservan los 7 más recientes (fecha de modificación y nombre) por carpeta; el resto pasa a `archivo/` con copia verificada.
- `vendedor_id` se sanea con `vendor_folder` (igual que el celular); un id que no quede válido (`..`, vacío) no se publica.
- Disparadores: botón «Publicar ahora»; hora diaria (por defecto 06:00, configurable en el panel y guardada en `drive_sync_settings`, migración 050); tras confirmar un import con jornadas recibidas (publica solo si el contenido cambió); y, para la configuración, al crear o editar un trabajador.
- Estado visible en el panel: último publicado y resumen o error. Cada publicación queda auditada (`drive_sync_publish`, módulo Importación).
- El celular busca el inventario en `inventario/por_vendedor/<id>/` y luego `inventario/` (el `Inventario_*.json` más reciente por fecha de modificación y, a igual fecha, por nombre), y la configuración en `inventario/por_vendedor/<id>/`, `configuracion/<id>/`, `inventario/`.

## Limpieza automática

Una vez al día (`drive_sync/cleanup.rs`, migración 051) o con «Limpiar ahora» se borran los `.json` de `inventario/archivo/` y `configuracion/<id>/archivo/` con más de 30 días, y los de `procesadas/` y `rechazadas/` (con su `.motivo.txt`) con más de 90. Una jornada procesada solo se borra si su contenido está en la base. No toca `jornadas/` ni los inventarios vigentes. La papelera de Drive sigue ocupando espacio hasta que Google la vacía.

## Recomendación de seguridad

Con Drive activo, cualquiera con acceso a la carpeta puede dejar un archivo. Se recomienda **Exigir firma**; el panel lo sugiere con un botón.
