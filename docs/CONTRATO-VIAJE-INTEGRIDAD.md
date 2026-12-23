# Viaje: integridad e idempotencia (PC) — H-03, H-05, H-06, H-07, H-08

Todo es **aditivo**: ningún campo existente cambia ni se vuelve obligatorio, `schema_version` sigue en 1 y un
celular o una jornada viejos funcionan idéntico. Complementa a `CONTRATO-VENTAS-DEVOLUCIONES-EDICION.md`.
Migraciones: **078** (`078_viaje_integridad.sql`) y **079** (`079_visitas_identidad_estable.sql`), solo aditivas y
re-ejecutables.

## H-03 · Un mensaje del relé que el PC no puede abrir NO se confirma

Antes: un sobre cifrado con una clave que el PC no tiene (PC reinstalado, clave rotada sin respaldo), un cuerpo sin
huella válida o un sobre dañado se entregaba a la importación como «archivo inválido», se rechazaba y se **confirmaba**
(`ack`) en el relé: quedaba `acked` 90 días y el reenvío del celular con el mismo `export_id` devolvía «duplicado»
(pérdida irrecuperable por ese camino).

Ahora (solo del lado PC, sin depender de un relé desplegado; es la «recomendación futura» `unreadable` del contrato del
relé 1.3 hecha localmente):

- El escáner detecta el aviso `{"relay_error": …}` que produce el transporte y **no lo ofrece a la importación ni llama
  a `ack`**. Deja la fila `drive_sync_files.state = 'unreadable'` (con el motivo en `error`) y el mensaje sigue
  `received_by_office` en el relé.
- **Alerta visible** `messages_unreadable` (nivel crítico) en el panel de sincronización del relé (`relay_status().alerts`)
  y contador `unreadable` en `drive_sync_status`. Dice qué pasó y qué hacer (restaurar el respaldo de claves o que el
  celular renueve la clave del PC y reenvíe).
- **Reintento**: el mensaje se vuelve a pedir cada 15 min (no en cada escaneo: cada lectura cuenta contra el tope diario
  de peticiones del relé) y el cursor del relé no avanza mientras haya ilegibles. Si el PC recupera la clave
  (respaldo restaurado) el siguiente reintento lo abre y entra por el camino normal; el aviso desaparece solo.
  Un aviso que ya no se refresca (el mensaje desapareció del relé) se limpia a las 2 h.
- Defensa en profundidad: aunque la pantalla (o una versión vieja) marque como «rechazado» un archivo ilegible del
  relé, `ack_one` no lo confirma.
- No hay botón «descartar»: un mensaje corrupto de verdad se queda hasta que el relé lo retire (retención del relé).
  El aviso se mantiene mientras exista.

**Qué debe hacer el celular:** nada obligatorio. Si ve su mensaje en `received_by_office` mucho tiempo, puede reenviarlo con
el mismo `export_id` y contenido cifrado con la clave actual del PC (`GET /v1/office-key`): el relé hoy lo toma como
`duplicate` (mismo `sha256` distinto → `409`), así que lo útil es reexportar con otro `export_id` (el PC deduplica ventas por
contenido).

## H-05 · «Resultados por resolver»

Tabla `delivery_result_rejections` (078): una fila por resultado de entrega (`deliveryResults[]`) que el PC no pudo guardar
(venta inexistente o anulada, fecha futura, > 500 por jornada, id/estado inválidos). Único por `(device_id, result_id)`
(o `(device_id, export_id, result_key)` si venía sin id): reimportar la jornada no duplica. El reporte de importación
trae `delivery_results {received, stored, duplicates, rejected[]}` (solo cuando la jornada trajo resultados).

- PC: pantalla «Resultados por resolver» (Trabajadores → Ventas por resolver) con «Dar por resuelto…» (nota obligatoria,
  queda en Auditoría). Un resultado rechazado que luego sí se guarda (la venta apareció y el celular lo reenvió) se cierra solo.
- PC → celular, **aditivo** en `agenda.json`, solo si hay algo que contar (sin rechazos el archivo queda byte a byte igual):

```json
"deliveryResultStates": [
  { "resultId": "11111111-1111-4111-8111-111111111111", "saleId": 41, "status": "rejected",
    "note": "La venta no existe o está anulada", "at": "2026-12-23T13:20:00Z" }
]
```

`status`: `rejected` (el PC no lo guardó; `note` = motivo; la entrega **no** quedó registrada en el PC) o `resolved` (el
administrador lo resolvió; `note` = lo que se hizo). Solo resultados con `id` válido; 60 días, máximo 200, del más
reciente al más viejo.

**Qué debe hacer el celular:** al ver un `resultId` conocido en `rejected`, mostrar «El PC no pudo guardar esta entrega: <note>»
(no reenviarla sola); en `resolved`, quitar la marca. Un celular viejo ignora el campo.

## H-06 · Visitas duplicadas

La identidad de una visita es **celular + tienda + hora de llegada**. `UNIQUE (device_id, COALESCE(customer_id,0),
COALESCE(customer_name,''), arrived_at)` (079) y el importador completa (salida, motivo, notas) la copia que ya estaba
cuando una jornada posterior trae la misma llegada con otro `visit_id`. La 079 deduplica los datos existentes: conserva la
más antigua (primera jornada que la trajo), le completa lo que le faltaba con las copias y **solo toca `workday_visits`**
(nunca ventas). Re-ejecutable.

## H-07 · Republicar el inventario tras cambios de existencias en el PC

`publish::stock_changed(pool, motivo)` (coalescido: una sola publicación 15 s después del primer cambio, aunque entren
cientos; la huella del contenido evita reescribir lo que no cambió) se llama, tras confirmar el cambio, desde: venta del PC,
anulación de venta, devolución, anulación de devolución, conteo físico con diferencias, recepción de lista de compra,
importación de jornadas del celular (nuevas) y reintento de «Ventas por resolver». Ya lo hacían: ajustes/entradas/salidas
de inventario, compras a proveedor y su anulación, edición de ventas, validación de devoluciones. `publish::stock_requests(pool)`
devuelve los motivos pedidos (diagnóstico y pruebas). No cubierto: restauración de respaldo.

## H-08 · El inventario viejo no pisa al nuevo

El inventario (Drive y relé) trae dos campos propios del contenido, **aditivos**:

```json
{ "snapshot_seq": 1766400123456, "generated_at": "2026-12-23T08:15:23.456Z", "...": "…" }
```

`snapshot_seq` es monotónico (mayor entre «el anterior + 1» y «ahora en milisegundos»; no baja aunque el reloj del PC
retroceda; se guarda en `drive_sync_settings.snapshot_seq`). **Tampoco baja al restaurar un respaldo** (M6): al
construir la base restaurada se conserva el mayor entre el valor de este equipo y el del respaldo
(`restore::carry_over_snapshot_seq`, `GREATEST`). Ninguno de los dos entra en la huella de contenido, así que no
provocan republicaciones por sí mismos.

**Qué debe hacer el celular:** guardar el mayor `snapshot_seq` aplicado y **no aplicar** un inventario con `snapshot_seq`
menor o igual (venga por Drive o por relé, con el nombre de archivo o `export_id` que traiga). Sin el campo (PC viejo) se
comporta como hasta ahora.

## H-18 · Cliente `TDA:<id>` que no existe en el PC

Una venta con `customer_key = "TDA:<n>"` (cliente que el PC mandó en la ruta) cuyo cliente `n` **no existe** en el PC
ya no entra «sin cliente» en silencio: queda **por resolver** con `retryable: true` y el motivo «El cliente TDA:n no
existe en el servidor». Cada reintento (volver a cargar el archivo, «Reintentar» en «Ventas por resolver») cuenta en
`rejected[].attempts` (campo aditivo del reporte guardado; ausente = 0). Al **5.º intento** (`MAX_CUSTOMER_RETRIES`)
pasa a `retryable: false` con el motivo «… (se intentó 5 veces: crea el cliente en el PC o descarta la venta)»: sigue
visible en «Ventas por resolver» hasta que el administrador la descarte. Sin cambios: `TDA:` sin número y `local:…`
siguen entrando sin cliente.

## H-09 / R-03 · `applied_shift_ids` con ventana y marca de agua (aditivo)

El formato de la jornada **no cambia** (el celular ya manda los ids). En el inventario que publica el PC:

- `applied_shift_ids` lista solo las jornadas sin rechazos recibidas en los últimos **120 días**
  (`APPLIED_WINDOW_DAYS`). `partial_shift_ids` y `unapplied_sale_ids` no se tocan.
- Si quedaron jornadas aplicadas fuera de la ventana, el inventario trae `"applied_before": "AAAA-MM-DD"` (hora de
  Bogotá): *toda jornada recibida antes de esa fecha ya está aplicada en estas existencias*. Sin jornadas viejas el
  campo **no aparece** y el archivo queda idéntico al de antes.
- **Qué hace el celular (hecho en M6):** trata como aplicada toda jornada propia enviada antes de `applied_before` (por el
  sello de 14 dígitos de su id, con o sin sufijo `-pN`; una parcial sigue restando lo no aplicado); un valor mal formado se ignora. Un celular que no lo entienda solo falla si cierra una jornada de más de 120 días que el PC ya
  recibió; con el celular al día no ocurre.
- **Alerta al 70 %:** al publicar por el relé, si un archivo pesa ≥ 70 % del tope de 512 kB se agrega un aviso en
  `PublishReport.warnings` (y `tracing::warn`) en vez de esperar al error del 100 %. No bloquea la publicación.

## Nota · Código de presentación automático (23-12)

El código con el que una presentación (caja, media caja…) viaja al celular ya no se escribe a mano: al marcar «Se vende», el PC le asigna `PR{id}` (el id de la presentación nunca se repite). Si ese texto ya lo usa un producto, una variante u otra presentación, usa `PR{id}-2`, `PR{id}-3`… Un código escrito antes a mano se respeta.

- **Un código ya publicado no cambia.** Si la presentación ya se vendió o se envió a un celular, el PC rechaza cambiar su código (y sus unidades o su tipo): un APK con el inventario viejo seguiría vendiendo con el código anterior. Se crea otra presentación y se desactiva la vieja.
- **El contrato JSON no cambia:** el snapshot sigue ofreciendo solo presentaciones con `for_sale` y con código, y un celular anterior que no conozca el campo no se ve afectado. Sin migración.
- Código: `src-tauri/src/modules/presentations/service.rs` (`automatic_code`), commit `7f8e0fa`.
