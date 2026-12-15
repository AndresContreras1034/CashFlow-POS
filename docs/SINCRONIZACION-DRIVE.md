# Sincronización por carpeta de Google Drive (contrato PC - celular)

El PC y los celulares intercambian archivos JSON por una carpeta que **Drive para escritorio** sincroniza. No hay OAuth ni secretos en la app: el PC solo lee y escribe archivos locales. La app nunca importa sola; «Traer de Drive» abre la misma vista previa «Revisa antes de agregar» y exige confirmación.

## Raíz y estructura

La raíz se elige con el selector de carpeta (Trabajadores > Recepción de jornadas > Google Drive). Puede ser la carpeta elegida (se crea `CashFlow-Sync` dentro) o una carpeta que ya se llame `CashFlow-Sync`.

```
CashFlow-Sync/
  jornadas/<vendedor_id>/Jornada_<vendedor_id>_<YYYY-MM-DD>_<export_id8>.json   (celular -> PC)
  inventario/                       Inventario_*.json (PC -> celular)
  inventario/por_vendedor/<id>/     opcional, por vendedor
  configuracion/<id>/               Configuracion_*.json (PC -> celular, preferida)
  procesadas/<vendedor_id>/<YYYY-MM>/   jornadas ya recibidas
  rechazadas/<vendedor_id>/             rechazos definitivos + <archivo>.motivo.txt
```

`vendedor_id`: el celular cambia por `_` todo carácter fuera de `A-Za-z0-9._-`, en carpeta y nombre. El PC aplica la misma regla (`vendor_folder`) al publicar y solo acepta carpetas que cumplan `A-Za-z0-9._-` (sin `..`, sin `/`, `\` ni nombre que empiece por punto).

## Lo que hace el celular

- Sube `Jornada_<id>_<fecha>_<8 del export_id>.json` escrita como `.json.part` y renombrada. Si el proveedor no renombra, escribe el nombre final y borra el `.part`: hay una ventana con archivo a medias.
- Puede firmar la jornada (ver `FIRMA-JORNADAS.md`); con firma el PC valida origen y vincula el celular.

## Lo que hace el PC

- Escáner en segundo plano: arranque + 30 s, cada 5 min, y al abrir Trabajadores / «Revisar ahora».
- Solo mira `jornadas/<vendedor>/*.json`. Ignora `.part`, `.tmp`, `.crdownload`, ocultos y todo lo que no termine exactamente en `.json`. Tope 1 MB.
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

## Publicación del PC hacia los celulares (fase posterior)

- Toda escritura del PC es atómica (`.tmp` y renombrar).
- Inventario: el celular toma primero `inventario/por_vendedor/<id>/` y luego `inventario/`, el `Inventario_*.json` más reciente por fecha de modificación y, a igual fecha, por nombre.
- Configuración: el celular busca `Configuracion_*.json` en `inventario/por_vendedor/<id>/`, `configuracion/<id>/`, `inventario/`. El PC publicará en `configuracion/<id>/`.

## Recomendación de seguridad

Con Drive activo, cualquiera con acceso a la carpeta puede dejar un archivo. Se recomienda **Exigir firma**; el panel lo sugiere con un botón.
