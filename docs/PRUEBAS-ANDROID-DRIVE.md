# Pruebas manuales en Android real: sincronización por Drive

Requisitos: un Android con la app de Google Drive instalada y la sesión iniciada, el APK de esta rama (`npx tauri android build --debug --target aarch64`, instalar con `adb install -r`), y en el PC la carpeta `CashFlow-Sync` compartida con la misma cuenta y abierta con Drive para escritorio (`G:\Mi unidad\CashFlow-Sync` o la ruta que uses). Contrato de carpetas y nombres: `docs/SINCRONIZACION-DRIVE-CELULAR.md`.

Para ver registros del celular: `adb logcat | findstr /i "SyncFolder Tauri chromium"`. Para ver el archivo en el PC: abrir `CashFlow-Sync\jornadas\<vendedor_id>\` en el Explorador (o en drive.google.com) y comprobar nombre, tamaño > 0 y que abre como JSON.

La tarjeta «Carpeta de sincronización» está en la pantalla Jornada.

| # | Prueba | Pasos | Resultado esperado | Dónde verlo en el PC |
|---|--------|-------|--------------------|----------------------|
| 1 | Elegir carpeta | Jornada > Elegir carpeta; en el selector abrir Drive > `CashFlow-Sync` > «Usar esta carpeta» > Permitir | La tarjeta muestra el nombre de la carpeta y estado conectado. Cancelar el selector no cambia nada y no da error | n/a |
| 2 | Permiso persistente | Con la carpeta elegida, forzar cierre de la app y abrirla; reiniciar el celular y abrir | Sigue conectada sin volver a elegir. `adb shell dumpsys package com.toonk.pos` no es necesario; basta con que «Sincronizar ahora» funcione | n/a |
| 3 | Subir jornada con red | Hacer 2 ventas, cerrar la jornada | Pendientes llega a 0 en segundos y «última subida» se actualiza | `jornadas\<vendedor_id>\Jornada_<id>_<fecha>_<8 del export_id>.json`, un `WorkdayExport` firmado; sin archivos `.part` |
| 4 | Subir sin red (cola) | Modo avión; cerrar jornada | La jornada queda pendiente (1), con intentos y próxima espera visibles; no se pierde ni se bloquea el cierre. El envío manual (compartir) sigue disponible | No aparece nada aún |
| 5 | Reintento al volver la red | Con la cola de la prueba 4, apagar modo avión | Se sube sola (evento `online`) o con «Sincronizar ahora» (ignora la espera). Pendientes baja a 0 | Aparece el archivo, una sola vez |
| 6 | Renombrado `.part` en el proveedor | Cerrar jornada y mirar rápido la carpeta en la app de Drive del celular o en el PC | Durante la escritura puede verse `<nombre>.json.part`; al terminar solo queda `<nombre>.json`. Si el proveedor no renombra, el plugin escribe el nombre final y borra el `.part` (anotar cuál caso ocurrió) | Nunca debe quedar un `.part` huérfano tras una subida exitosa |
| 7 | Reenviar el mismo export (idempotencia) | «Sincronizar ahora» o reencolar la misma jornada ya subida | No se crea un duplicado ni se pisa el archivo (`exists`); pendientes en 0 | Un solo archivo con ese nombre; fecha de modificación sin cambio |
| 8 | Bajar inventario | Dejar un `Inventario_*.json` nuevo en `inventario\` (o en `inventario\por_vendedor\<id>\`, que tiene prioridad); abrir la app con red | Se aplica el inventario más reciente, incluidas las tiendas de ruta; se actualiza «última bajada» | Es el archivo con fecha más reciente de la carpeta |
| 9 | Bajar configuración | Dejar `Configuracion_*.json` con `worker.id` propio (en `inventario\`, `por_vendedor\<id>\` o `configuracion\<id>\`) y otro con `worker.id` ajeno, más reciente | Se aplica solo el del vendedor propio; el ajeno se ignora | Los dos archivos en sus rutas |
| 10 | `snapshot_id` repetido | Volver a abrir la app o pulsar «Sincronizar ahora» sin cambiar el inventario | Se omite («ya es el actual»): no se reaplica ni se pierde stock vendido del día | Mismo `snapshot_id` dentro del JSON |
| 11 | Archivo dañado | Poner un `Inventario_*.json` truncado o con JSON inválido como el más reciente | La app muestra el error en la tarjeta y sigue con el último inventario válido; no se borra nada | El archivo dañado |
| 12 | Cierre y reapertura con cola pendiente | Modo avión, cerrar jornada, forzar cierre de la app, abrirla (aún sin red), luego con red | La cola persiste (`localStorage`); al abrir con red se sube sola y se genera/firma de nuevo desde lo guardado | Archivo con el mismo nombre que habría tenido |
| 13 | `vendedor_id` con caracteres raros | Configurar un trabajador con id como `Ana/Pérez #1 ñ` y cerrar jornada | Carpeta y archivo con los caracteres fuera de `A-Z a-z 0-9 . _ -` cambiados por `_` (ej. `Ana_P_rez__1__`); sin subcarpetas inesperadas por la `/` | `jornadas\Ana_P_rez__1__\...`. El PC debe aplicar la misma regla al buscar |
| 14 | Permiso revocado | En Drive o Ajustes quitar el acceso a la carpeta o eliminarla; cerrar jornada | Mensaje «La carpeta ya no está autorizada. Vuelve a elegirla.»; la jornada queda en cola, no se pierde. Al volver a elegir la carpeta se sube | n/a |
| 15 | Recepción en el PC | En el PC abrir Recepción de jornadas > «Traer de Drive» tras las pruebas 3, 5 y 12 | Las jornadas aparecen una vez cada una, con firma válida | Mismo `export_id` que en el celular |
| 16 | Subcarpeta `CashFlow-Sync` | Elegir la carpeta padre (que contiene `CashFlow-Sync`) en vez de la propia | Trabaja dentro de `CashFlow-Sync`; si se elige directamente `CashFlow-Sync`, esa es la raíz | Archivos dentro de `CashFlow-Sync\jornadas` y no de una carpeta anidada nueva |
| 17 | Carpetas `archivo/` del PC | Dejar un `Inventario_*.json` o `Configuracion_*.json` más reciente solo dentro de `inventario\archivo\`, `inventario\archivo\<id>\` o `configuracion\<id>\archivo\`; abrir la app con red | La app los ignora (no lista recursivo): sigue con el archivo vigente fuera de `archivo`; nunca aplica un archivado | Los archivos archivados por el PC (fase 3) |
| 18 | Carpeta del vendedor ya creada por el PC (sin duplicar) | En el PC crear `jornadas\<vendedor_id>\` y, sin esperar a que Drive la refleje en el celular, cerrar la jornada en el celular | Se reutiliza la carpeta existente (el plugin vuelve a listar y reintenta una vez tras ~1.5 s); no aparece `<vendedor_id> (1)`. Si ya hay duplicadas se usa la de nombre exacto o la más antigua | Una sola carpeta `jornadas\<vendedor_id>\` con el archivo dentro |
| 19 | Drive solo con Wi-Fi / subida pausada | En Drive > Ajustes > Uso de datos activar «Transfer files only over Wi-Fi», con datos móviles cerrar la jornada | La tarjeta dice «Guardado en Drive; llegará al PC cuando Drive suba el archivo» y muestra la ayuda para apagar esa opción; no se da por enviado al PC. Al apagarla (o con Wi-Fi) el archivo llega | El archivo aparece solo cuando Drive termina de subirlo |

Anotar por prueba: modelo del celular, versión de Android, versión de Drive y si pasó o falló. Las pruebas 6 y 14 dependen del proveedor y son las más importantes para decidir si hace falta ajustar el plugin.

## Pruebas del registro por nombre (antes de generar el APK de entrega)

| # | Prueba | Resultado esperado |
|---|--------|--------------------|
| R1 | Huawei Y8p: escribir nombre, pegar el código y pulsar «Conectar con Drive» | Entra sin abrir «Archivos» ni pedir cuenta de Google |
| R2 | Código incompleto, y sin internet | Aviso claro; no entra |
| R3 | Con `CashFlow-Sync` en el Drive del PC | Se crea `jornadas\V00N\Perfil_V00N.json`; el celular recibe el inventario |
| R4 | Segundo celular con otro nombre | Recibe el siguiente ID (V00N+1) |
| R5 | Reinstalar y escribir el mismo nombre | Recupera su ID anterior |
| R6 | Cerrar una jornada y revisar el PC | El PC no marca `Perfil_*.json` como inválido; el vendedor aparece con su ID y nombre |
| R7 | Historial de ventas en el celular | «Hoy · Ayer · 7 días · Todo · Filtros» se ven en una fila y bien alineados |
