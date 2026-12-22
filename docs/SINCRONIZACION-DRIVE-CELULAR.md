# Sincronización por Drive: lado celular

Complemento del archivo firmado de jornada (`src/utils/signedWorkday.ts`, rama del PC: `docs/FIRMA-JORNADAS.md`). Sin servidor propio: el celular y el PC leen y escriben la carpeta `CashFlow-Sync` de la cuenta de Drive del negocio por HTTPS, a través del mismo script de Apps Script (cada uno con su clave).

## Carpeta

```
CashFlow-Sync/
  jornadas/<vendedor_id>/Jornada_<vendedor_id>_<AAAA-MM-DD>_<huella del export_id>.json
  inventario/Inventario_*.json
  inventario/por_vendedor/<vendedor_id>/Inventario_*.json   (opcional, tiene prioridad)
  inventario/Configuracion_*.json  (o por_vendedor/<id>/ o configuracion/<id>/)   (opcional)
  jornadas/<vendedor_id>/Perfil_<vendedor_id>.json   (lo crea el celular al registrarse)
```

- Si al subir una jornada el script responde `exists`, el celular lee ese archivo y lo compara con el que iba a subir: solo si es idéntico la da por enviada. Si difiere (p. ej. alguien con la clave creó antes un archivo con ese nombre predecible) NO la marca enviada, no la sobrescribe (el script no reemplaza `Jornada_*`) y la deja en cola con el aviso «ya existe un archivo con este nombre y su contenido es distinto». El PC verá el archivo ajeno como rechazo (firma inválida); el administrador debe borrarlo de Drive para que el reintento suba la jornada real.
- `vendedor_id` es `worker.id` del `Configuracion_*.json`. Si trae caracteres fuera de `A-Z a-z 0-9 . _ -` se cambian por `_` (el PC debe aplicar la misma regla al buscar la carpeta).
- Subida: un archivo por cierre de jornada; contenido = el envoltorio firmado de siempre (un solo `WorkdayExport` por archivo), sin cambios. Se escribe como `<nombre>.json.part` y se renombra al final; el PC ignora lo que no termine en `.json`. El mismo `export_id` da el mismo nombre: si ya existe, no se pisa (reenviar es seguro).
- Bajada: al abrir la app y al volver la red se toma el `Inventario_*.json` más reciente (por fecha de la carpeta, luego por nombre) y el `Configuracion_*.json` más reciente cuyo `worker.id` sea el propio. El inventario pasa por el mismo `applyInventory` de siempre (incluye tiendas de ruta) y se omite si su `snapshot_id` ya es el actual. Sin red o con un archivo dañado la app sigue con el último inventario.

## Conexión directa (la forma normal)

El celular habla por HTTPS con un Google Apps Script publicado en la cuenta del negocio. No usa el selector de Android, ni la app de Drive, ni servicios de Google (sirve en Huawei).

Lo hace el administrador una sola vez, con la **misma cuenta de Google del PC** (la carpeta `CashFlow-Sync` debe estar en «Mi unidad»):

1. En https://script.google.com crear un proyecto nuevo y pegar `docs/drive-script/Codigo.gs`.
2. Elegir la función `configurar`, pulsar **Ejecutar** y autorizar. Google avisa que la app no está verificada porque es un script propio: «Configuración avanzada» → continuar. Copiar la **Clave** del registro.
3. **Implementar → Nueva implementación → Aplicación web**. «Ejecutar como»: yo. «Quién tiene acceso»: cualquier usuario. Copiar la URL que termina en `/exec`.
4. El código de conexión es `URL#CLAVE` (la URL, el signo `#` y la clave, sin espacios). Enviarlo a cada vendedor.

Para no repartirlo, se puede meter en el APK: crear `.env.local` en la raíz con `VITE_DRIVE_CODE=URL#CLAVE` (entre comillas) y compilar. Así el vendedor solo escribe su nombre; el APK pasa a ser tan sensible como el código.

Quien tenga el código puede leer `CashFlow-Sync` y escribir jornadas: tratarlo como una contraseña. Para cambiarlo: borrar la propiedad `KEY` en «Configuración del proyecto», ejecutar `configurar` y repartir el nuevo. Si se edita el script, publicar con «Administrar implementaciones → editar → Nueva versión» para conservar la URL.

Cuándo sincroniza: al abrir la app, al volver la red o la app, cada vez que se registra una venta o una visita y cada 60 s con la app abierta (`SYNC_EVERY_MS` en `src/utils/advances.ts`). No hay «cerrar jornada» manual: el celular empaqueta y sube solo lo pendiente. Con la app cerrada no sincroniza (solo la ubicación).

Respaldo si falla: lo pendiente queda en cola y se reintenta solo. Como último recurso, «Hoy» → «Sin conexión con Drive» → «Compartir mis ventas por WhatsApp o correo» saca el archivo firmado; no es un paso del día normal, y el PC lo recibe cargándolo en Trabajadores → Recepción de jornadas.

## Restablecer el PIN de un vendedor

En Drive, dentro de `CashFlow-Sync/configuracion/<id>/`, el administrador sube un archivo llamado `RestablecerPIN_AAAA-MM-DD.json` con la fecha de hoy (el contenido no importa). El vendedor toca «Olvidé mi PIN: ya lo autorizó el administrador». Vale ese día y el siguiente, una sola vez. Confirmar antes por teléfono que quien lo pide es el vendedor.

## Firma y rechazos del PC

El celular ya no muestra su huella ni pide vincularse: el PC reconoce solo al celular de un vendedor activo del equipo (ver `docs/FIRMA-JORNADAS.md` en la rama del PC); uno revocado o con otra clave le pide al administrador «Aceptar este celular». Si el PC aparta una jornada, el celular lee `rechazadas/<vendedor>/<archivo>.motivo.txt`, explica qué hacer y ofrece **Reenviar** (el PC vuelve a revisar lo que reaparece en `jornadas/`). El aviso se quita al reenviar o cuando el PC confirma la jornada.

**Antes de desinstalar o borrar datos:** la clave de firma se pierde y hay que revocar el vínculo en el PC y el administrador debe aceptar el celular nuevo. Android 10+ ofrece conservar los datos al desinstalar: márcalo si vas a reinstalar.

El `device_id` es `movil-<vendedor_id>`: no cambia entre sesiones ni al actualizar. Dos celulares con el mismo ID (mismo nombre registrado) se rechazarían entre sí.

## Primer uso: nombre + ID automático

Si el PC ya creó al vendedor (`configuracion/<id>/`) con ese nombre, sin contar tildes ni mayúsculas, se usa su ID: las tiendas están asignadas a él. Un celular registrado con un ID que el PC no tiene avisa en la pestaña Hoy y permite escribir el nombre del PC.

`Configuracion_*.json` no es obligatorio. El vendedor escribe su nombre, pega el código y pulsa **Conectar con Drive**.

1. El ID es el siguiente libre de `jornadas/` con forma `V001`, `V002`…, reservado creando `jornadas/<ID>/Perfil_<ID>.json` con `{format: "cashflow-worker-profile", id, name}`.
2. Reinstalación: un perfil con el mismo nombre (sin distinguir mayúsculas) reutiliza su ID. Dos vendedores no deben usar el mismo nombre.
3. El PC registra al vendedor con el ID y nombre de su primera jornada. Datos del negocio y correo del administrador solo llegan si además hay un archivo de configuración.

## Mecanismo

Conexión directa por HTTPS con el script de Drive (`src/utils/driveLink.ts`); no usa el selector de carpetas de Android, ni la app de Drive, ni OAuth. La app está hecha con Tauri 2 (móvil) y queda un plugin propio de Android solo para lo que necesita el sistema:

- `src-tauri/gen/android/app/src/main/java/com/toonk/pos/SyncFolderPlugin.kt`: ubicación (también con la app cerrada) y avisos en la barra de notificaciones.
- `src-tauri/src/sync_folder.rs`: comando `sync_folder` que solo reenvía esas tres órdenes permitidas al plugin.
- `src/utils/driveSync.ts` (nombres, cola, reintentos, descarga; sin dependencias nativas, con pruebas) y `src/services/driveSync.service.ts` (puente y orquestación).
- Pestaña Hoy (`/worker-json`): tarjeta «Sincronización con Drive» (pegar el código, estado, última subida y bajada, pendientes, «Sincronizar ahora», dejar de usar).

Un celular que todavía tuviera guardada una carpeta elegida con el selector de la versión anterior la descarta al abrir y pide conectar con Drive de nuevo.

## Cola y reintentos

Cada día con ventas o visitas pendientes queda en cola (`localStorage`, solo `export_id`, nombre y vendedor) y se intenta subir de inmediato. El contenido se vuelve a generar y firmar desde lo guardado en cada intento, así la cola es liviana. Si falla (sin red, permiso revocado): se conserva, se cuenta el intento y los reintentos automáticos esperan 30 s, 1 min, 2 min… hasta 1 h. Se reintenta al abrir la app, al volver la red (`online`) y con «Sincronizar ahora» (ignora la espera). El envío manual (compartir el archivo desde «Sin conexión con Drive») es el respaldo.

## Qué stock muestra el celular

- El inventario que baja del PC es una **foto** del PC en el momento de publicar (hora diaria o «Publicar ahora»). No es en vivo.
- El celular **descuenta localmente** sus propias ventas sobre esa foto. El PC descuenta cuando **importa** la jornada.
- Por eso las cifras de celular y PC pueden diferir (p. ej. Bocadillo veleño 20 en el celular y -13 en el PC) hasta que el PC publique de nuevo y el celular baje esa foto.
- El celular baja la foto al abrir la app (tras el PIN), al volver la red, al volver a la app y con «Sincronizar ahora». La tarjeta «Carpeta de sincronización» muestra el nombre y la hora del inventario aplicado, la última revisión de la carpeta y, si falla, el motivo.
- El `snapshot_id` del archivo identifica el **catálogo de precios**, no el stock: dos publicaciones con otras existencias traen el mismo `snapshot_id`. Por eso el celular decide si ya aplicó un inventario con el nombre del archivo y una huella de su contenido (antes comparaba solo el `snapshot_id` y se saltaba las fotos nuevas).

### Reconciliación (qué pasa con las ventas del celular al bajar una foto nueva)

Stock mostrado = stock de la última foto − ventas que esa foto aún no descuenta. Una venta no está descontada en la foto si (a) aún no se ha enviado o (b) está en una jornada enviada cuyo `shift_id` no figura en `applied_shift_ids` de la foto.

- Venta sin enviar: se sigue restando localmente; bajar una foto nueva no la borra ni la toca. No se pierde.
- Jornada enviada y ya importada por el PC (su `shift_id` está en `applied_shift_ids` de la foto): no se vuelve a restar, porque la foto ya la trae. No hay doble descuento.
- Jornada enviada pero aún no importada por el PC: se sigue restando localmente hasta que el PC la importe y publique.
- Venta rechazada por el PC en una jornada recibida (`unapplied_sale_ids`): se sigue restando, solo esa.
- Riesgos: la foto solo evita el doble descuento si el PC la publica después de importar la jornada. Una venta que no llega a subirse (celular sin red por días) no llega al PC (solo queda local). Si se borra la base del celular (o se reinstala) se pierden las ventas sin enviar: guardar el respaldo antes.

## Avances entre celulares

Para vendedores que venden del **mismo inventario**. Cada celular sobrescribe `avances/Avance_<vendedor_id>.json` con sus ventas sin descontar y las de los últimos 14 días, y resta las de los demás que su propio inventario no incluye. Ocurre al abrir la app, al volver a ella, con cada venta o visita, con «Sincronizar ahora» y cada 60 s con la app abierta (no en segundo plano). No es en vivo: dos vendedores todavía pueden vender la última unidad. Un avance de más de 7 días se ignora. No va firmado y el PC no lo importa.

## Protecciones

- Un inventario con fecha y hora anteriores al aplicado no lo reemplaza. Si el reloj del PC retrocedió, volver a conectar con Drive lo desbloquea.
- Al conectar con Drive se encolan las jornadas que el PC no ha confirmado.
- El avance se publica antes de subir la jornada.

## Limitaciones conocidas

- Histórico: las notas del selector de carpetas de Android (SAF, `.part`, Drive solo con Wi-Fi) ya no aplican; se quitó en la versión de conexión directa.
- La subida por el script puede tardar en verse en el PC; la confirmación real sigue siendo la del PC (la tarjeta lo dice: «llegarán al PC cuando Drive los suba»).
- La ubicación exacta del `Configuracion_*.json` no estaba fijada: se busca en las tres rutas de arriba.
- No se verificó en un dispositivo real (ver el reporte de la entrega).
