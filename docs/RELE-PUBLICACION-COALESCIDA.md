# Publicación coalescida por el relé (PC, cliente del contrato 1.3)

Rama `feat/pc-rele13`. Solo cambia el **lado cliente del PC**; el relé (`rele-render`) no se toca ni se despliega.
La publicación por Drive **no cambia**.

## Por qué
Cada republicación de inventario/agenda/configuración creaba un mensaje `down` por celular. El relé 1.3 reemplaza los
`down` viejos sin confirmar (`replaced`), pero **los reemplazados siguen contando** hacia los 200 `down`/día por celular
(`MAX_DOWN_PER_DAY`). Con una venta cada pocos segundos el cupo se agotaba (auditoría R-05/R-15).

## Reglas (`src-tauri/src/modules/drive_sync/relay/publish.rs`)
| Regla | Valor (constante) | Detalle |
|---|---|---|
| Ventana de coalescencia | `MIN_GAP_SECS` = 180 s (3 min) | A lo sumo una publicación por **celular y tipo** (`agenda`/`config`/`inventory`). Se mide con `drive_publish_targets.published_at` del último envío exitoso. |
| Celulares activos | `ACTIVE_DAYS` = 14 | Solo a celulares cuyo `last_seen_at` (o, si es nulo, su alta) es de los últimos 14 días. Sin ningún dato se considera activo (un celular recién vinculado recibe su configuración). Al volver, su huella sigue distinta y recibe el **último** estado. |
| Solo si cambió | huella ya existente | Igual que antes: `drive_publish_targets.sha256`. |
| Presupuesto propio | `DOWN_SOFT_CAP` = 150 / 24 h por celular | Margen bajo los 200 del relé. Al llegar, el envío espera hasta que el más viejo salga de la ventana de 24 h. Es **en memoria** (`Runtime.down_log`): se pierde al reiniciar la app. |

**Nada se pierde.** Un cambio que llega durante la espera no se envía ni se registra: `PublishReport.deferred > 0` deja
`publish_pending = TRUE` y el ciclo de fondo (`publish::spawn`) vuelve a publicar cuando se abre la ventana
(`retry_in_secs`). Lo que sale siempre es el estado **actual** (se reconstruye en cada pasada), nunca uno intermedio.
El botón «Publicar ahora» también respeta la ventana (el resumen dice «N en espera de su ventana»).

**Idempotencia.** `export_id = <tag>-<huella16>-<inicio de ventana>-<época>`: un reintento del mismo contenido dentro de la
misma ventana lleva el mismo id y el relé responde duplicado (200). Dos envíos separados ≥ 3 min siempre caen en ventanas
distintas (volver a un contenido anterior no choca). El sufijo de época (`StoreInfo.epoch`) hace que tras una restauración
del relé el mismo contenido sea un mensaje nuevo.

## `GET /v1/status` (contrato 1.3, todo opcional)
`StoreInfo` ahora lee `storage_bytes`, `storage_limit_bytes`, `storage_used_ratio` y `counts.open_by_kind`. Un relé 1.2 no
los trae y todo sigue igual; campos desconocidos se ignoran; si `storage_bytes` es `null` el cociente se ignora. Si falta el
cociente pero hay bytes y tope, se calcula.

* `drive_sync_status` (`DriveStatus`) añade, **de forma aditiva**, `relayStorageUsedRatio` y `relayOpenByKind` (se omiten del
  JSON si no hay dato; TS: opcionales). Vienen de la última consulta de estado en memoria (cada 10 min).
* Alertas visibles (`RelayStatus.alerts`, mientras dure): `relay_storage_70` (amarilla) y `relay_storage_90` (crítica):
  «El relé está al X % de su almacenamiento».
* Sin spam: el registro de auditoría (`relay_storage_70` / `relay_storage_90`) se escribe **una vez por umbral y día local**
  (`sync::storage_notice`, tras cada escaneo). No hay migración: se consulta `audit_events`.

## `replaced` y `ack_reason`
La respuesta del `PUT /v1/config/:device` puede traer `replaced:n` (se lee y se anota en el log; ausente = 0, relé 1.2).
Los mensajes con `ack_reason:"replaced"` que llegaran en `GET /v1/pending` se omiten (sin cuerpo). Campos desconocidos no rompen.

## Fuera de alcance
R-06 (nonce en GET), firma y contrato no cambian. Sin migración (la 081 no se usó).

## Qué necesita el relé desplegado
* **Nada para que funcione** contra un relé 1.2: la coalescencia y los celulares activos son del PC y valen desde ya.
* Para el **ahorro de almacenamiento** (los `down` viejos se reemplazan) y para ver el **% de almacenamiento** hay que
  desplegar el relé 1.3 (con su migración D1 `0004_ack_reason.sql` aplicada **antes**).
* Sin el relé 1.3 los `down` sin confirmar se acumulan como antes (ahora con menos frecuencia).

## Pruebas (`relay/relay_tests.rs`, doble fiel `fake_relay.rs` con `contract_13`)
Coalescencia (5 republicaciones = 1 mensaje, el último estado), cambio posterior, celular inactivo/recién vinculado,
presupuesto 24 h, status 1.2 y 1.3, alertas 70/90 % y una vez por día, `storage_bytes:null`, `replaced`/`ack_reason`.
El reloj se simula retrocediendo `published_at`.
