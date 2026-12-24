# CONTRATO «sin clave» — extensión de la 1.3 (CONTRACT_VERSION sigue en `1.3`)

Decisión del dueño: no teclear la clave del relé en el PC ni en el celular; configurarlo en el servidor; y que las invitaciones no caduquen.
**No cambia la forma del API** (solo campos nuevos opcionales y valores nuevos aceptados bajo configuración), por eso `contract` sigue en `"1.3"`. Con la configuración por defecto el relé se comporta **exactamente** como antes.
El cliente PC detecta el modo por la respuesta (ver §3), no por la versión.

## 1. Variables de configuración (servidor; ninguna es secreta)

| Variable | Por defecto | Efecto |
|---|---|---|
| `FIRST_OFFICE_OPEN` | ausente = `false` | `1`/`true`/`on`: el alta del PC (`role:"office"`) **no exige código** mientras no haya **ningún PC activo**. |
| `FIRST_OFFICE_WINDOW_HOURS` | `0` (sin ventana) | N>0: el modo abierto se apaga solo N horas después de la **primera vez que el relé lo miró** (arranque del isolate/proceso con la bandera activa, o primer alta de PC). Ese instante se guarda en `bootstrap_state` (sin migración). Cambiar N crea una ventana nueva que empieza en ese momento. |
| `INVITE_TTL_HOURS` | ausente = comportamiento anterior | Solo afecta a **invitaciones** 1.2 (peticiones con `worker_ref`, `worker_name`, `ttl_minutes`, `max_uses` o `auto_approve`). N>0: caducidad por defecto N horas y tope `max(7 días, N h)`; `0`: **sin caducidad**. Los códigos cortos 1.1 (`ttl_seconds` 60–900) no cambian. |
| `OFFICE_BOOTSTRAP_CODE` | — | Sin cambios. Sigue siendo la vía para un 2.º PC o para recuperar un PC perdido. |

Valores inválidos de las tres variables nuevas se ignoran (valen los por defecto).

## 2. Alta del PC con modo abierto (`POST /v1/devices`, `role:"office"`)

Cuerpo igual que hoy; **`code` pasa a ser opcional** para `office` (solo si `FIRST_OFFICE_OPEN` está activa; si no, sigue siendo `400 code requerido`). El PC sigue firmando la petición con su clave (prueba de posesión) y debe enviar `enc_public_key`.
Si en modo abierto llega un `code` y **coincide con el secreto de arranque** se usa la vía de siempre (consume el secreto, sustituye al PC activo). Si llega un `code` que no coincide y el modo abierto está disponible, **se ignora** (el alta sin clave procede).

Decisión del servidor (en este orden), con `FIRST_OFFICE_OPEN` activa y sin secreto válido en la petición:

| Situación | Respuesta |
|---|---|
| La clave ya es el PC activo (reintento) | `200` igual que un alta (`device_id`, `role:"office"`, `status:"active"`, `office`, `store_epoch`, `server_time`) |
| Ya hay otro PC activo, sin `code` | `409 office_exists` — «Ya hay un PC registrado en este relé; para registrar otro hace falta el código de arranque» |
| Ya hay otro PC activo, con `code` erróneo | `403 code_invalid` (cuenta como alta fallida: `429 enrollment_locked` tras 10 por IP/15 min) |
| No hay PC activo pero la ventana venció, sin `code` | `403 open_window_closed` — «La ventana de alta sin clave ya terminó; hace falta el código de arranque» |
| …ventana vencida, con `code` erróneo | `403 code_invalid` |
| No hay PC activo, ventana vigente, la clave está registrada pero revocada | `409 device_exists` |
| No hay PC activo, ventana vigente (o sin ventana) y **gana el reclamo atómico** | `201` (alta normal) |
| …pero **otra alta simultánea ganó antes** | `409 office_exists` (sin `code`) / `403 code_invalid` (con `code` erróneo); no se crea nada |

«El primero gana» es atómico (`bootstrap_state` con clave `sha256("rele-open-first-office")`, `INSERT … ON CONFLICT DO NOTHING`): **el modo abierto sirve una sola vez en la vida del relé**; si el PC se pierde después hay que usar el secreto de arranque (`403 open_window_closed`/`409 office_exists` lo dicen). Una vez hay un PC activo el modo abierto queda cerrado por sí solo.
El mensaje de error nunca incluye códigos ni secretos; los registros del servidor solo guardan `método ruta estado ms`.

**Segundo PC «por aprobación del PC activo»: NO está implementado** (no existe ese endpoint). Con modo abierto, un 2.º PC exige el secreto de arranque (si no hay secreto configurado, no es posible hasta ponerlo).

### Qué debe hacer el PC (Rust)
1. Con el relé configurado sin clave: enviar `POST /v1/devices` **sin `code`** (o con `""`).
2. `201`/`200` → guardado el `device_id`; mostrar al usuario la **huella del relé** (ver §5): `device_id` del PC y `store_epoch`.
3. `409 office_exists` → «Ya hay un PC registrado»: ofrecer introducir el código de arranque. `403 open_window_closed` → ídem. `403 code_invalid` → código erróneo.
4. Un PC que ya funciona con clave de arranque no cambia nada.

## 3. Cómo sabe el PC si el relé está en modo abierto
No hay campo nuevo en `/healthz` (no se subió el contrato). El PC intenta el alta sin `code`: un relé sin la bandera responde `400 bad_request` con mensaje `code requerido` → entonces pedir el código como hasta ahora.

## 4. Invitaciones sin caducidad (`POST /v1/enrollment-codes`, office)

Con `INVITE_TTL_HOURS=0`:
- Invitación **sin** `ttl_minutes` ni `ttl_seconds` → no caduca. `ttl_minutes: 0` → no caduca. `ttl_minutes` 1–10080 → caduca como siempre. (`ttl_minutes:0` solo es válido con política 0; sin ella `400`.)
- `201 {"code":"XXXX-XXXX","expires_at":253402300799,"ttl_seconds":0,"no_expiry":true,"id":"c_…","max_uses":N,"worker_ref":…,"worker_name":…,"auto_approve":…}`.
  `expires_at` sigue siendo un entero (9999-12-31T23:59:59Z) para que un cliente viejo no falle; `no_expiry:true` es la señal real (campo nuevo, solo presente cuando aplica).
- `GET /v1/enrollment-codes`: los ítems sin caducidad llevan `"no_expiry":true`.
- Se conservan `max_uses` (1–5; **nunca** se canjea más veces: el descuento de usos es atómico en la base), `MAX_DEVICES_PER_WORKER` (`409 device_limit`), `worker_ref_mismatch`, `INVITE_MAX_ACTIVE` y la **revocación**: `DELETE /v1/enrollment-codes/:id` → desde ese momento un celular nuevo recibe `403 code_revoked` aunque no haya caducado. (Un celular que ya canjeó la invitación y reintenta el mismo alta recibe `200` idempotente; no consume usos.)
- Una invitación sin caducidad agotada o revocada queda en la tabla (no se barre; ocupa unos bytes). No cuenta como activa.
- Auto-aprobación: ya existe (`auto_approve:true` exige `worker_ref`); el celular queda `approved_by_office=true` y la respuesta del alta incluye `auto_approved:true`. Con `auto_approve:false`/ausente `auto_approved:false` y el PC aprueba con `POST /v1/devices/:id/approve`.

Con `INVITE_TTL_HOURS=N` (>0): respuesta con `ttl_seconds` = lo aplicado (el tope del servidor manda sobre `ttl_minutes`; no da error).

## 5. Riesgo de seguridad y mitigación
**Riesgo:** con `FIRST_OFFICE_OPEN` activa y todavía sin PC registrado, **cualquiera que conozca la URL del relé puede registrarse como oficina** y recibir las bajadas (cifradas a su clave) y las claves públicas de los celulares que se den de alta después; además las invitaciones sin caducidad, si se filtran, valen hasta usarse o revocarse (máx. `max_uses`, 1–5).
**Mitigaciones recomendadas:**
1. Activar `FIRST_OFFICE_OPEN` solo durante el despliegue y con **`FIRST_OFFICE_WINDOW_HOURS` corta** (p. ej. 1–2); quitar la bandera tras el alta.
2. El PC debe **mostrar la huella/id del relé registrado** (`device_id`, `kid` de `office`) para que el dueño compruebe que el PC registrado es el suyo; si ve `409 office_exists` en su primer intento, alguien se adelantó: poner `OFFICE_BOOTSTRAP_CODE` nuevo y recuperar con el secreto.
3. El modo se apaga solo: en cuanto hay un PC activo, y para siempre tras el primer reclamo.
4. No publicar la URL del relé; usar invitaciones con `max_uses` bajo y revocar las que no se usen (`DELETE`).
5. El tráfico de negocio sigue firmado y cifrado; el modo abierto solo afecta al alta del primer PC.

## 6. Pruebas
`test/sin-clave.test.ts` (memoria y D1/SQLite): primer PC sin código, segundo rechazado, carrera de 6 altas, ventana vencida/ampliada, bandera apagada = comportamiento previo, invitación TTL 0 canjeada 200 días después y agotada, revocada rechazada, política N, código nunca en logs.
