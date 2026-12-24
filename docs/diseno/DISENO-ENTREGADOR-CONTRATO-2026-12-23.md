# Diseño: contrato PC↔celular del ENTREGADOR (QOE-10) — capacidad `deliveryDetail`

Fecha: 2026-12-23 · Agente de diseño, **solo lectura** (no se editó código, no se compiló, no se tocó ninguna base ni repo).
Base leída: `wt-pc-integracion` y `wt-movil-integracion`. **[V]** = leído en código (archivo:línea). **[S]** = supuesto / no verificado.
Relacionado: `DISENO-RUTAS-POR-DIA-2026-12-23.md` (R-4/R-5/R-6; este documento **reemplaza** su propuesta de nombres), `QOE-TRABAJADOR-ENTREGADOR-2026-12-23.md` §9, `BACKLOG-GRANDE` §31 (RUTA-02), §34.

## 0. Decisiones por defecto (resumen)

1. **Una sola capacidad nueva `deliveryDetail`**, apagada (`0`) por defecto, que cubre: renglones del pedido, teléfono/dirección/coordenadas por entrega y entrega parcial. Apagada **no viaja** en `capabilities` y `agenda.json` queda **byte a byte igual** (mismo patrón que `relay_auto_link`: `capabilities.rs:56-64`, `#[serde(skip_serializing_if = "is_off")]`).
2. **Se reutilizan los nombres que ya existen**: en líneas de devolución el PC ya usa `productId`, `name`, `quantity`, `quantityMilli` (`plan.rs`, struct `ReturnValidationItem`); en `route_stores` ya usa `phone`, `address`, `latitude`, `longitude` (`snapshot.rs:42-52`). **No** se usa `qty` (lo propuesto en RUTAS R-4): sería otro nombre para lo mismo.
3. **Carga total del camión y resumen de cierre se calculan en el celular** a partir de lo que ya recibe (renglones) y de sus `delivery_results` locales. **No viajan**: nada que desincronizar.
4. **Entrega parcial = solo registro.** `status` sigue siendo `delivered` | `not_delivered` (el PC viejo rechaza cualquier otro valor: `plan.rs:373` `validate_result`, «status debe ser delivered o not_delivered»). Se agrega `partial:true` + `items[]` con lo entregado. **No** toca `sales`, `sale_items`, `sale_payments`, `fiados`, stock ni caja (igual que hoy: `results.rs:1-3`).
5. **Ventana de detalle:** los renglones solo se publican para entregas de **hoy y mañana**; los 7 días siguen publicándose, los lejanos sin `items`, para no inflar `agenda.json` (límite del celular 512 KB: `agenda.ts:65`).
6. Migración nueva solo para guardar el parcial (§5). **Número: pedirlo al coordinador** (en el árbol existen 082, 084, 087, 088; 083/085/086 los tienen otros agentes; 085 = F-13). No tomar 089 a ciegas.

## 1. Cómo es hoy (evidencia)

| Pieza | Dónde | Detalle |
|---|---|---|
| Entrega derivada | `plan.rs:126` `DeliveryEntry {sale_id, weekday, store_id, store_name, sale_ref, amount_due}` | Sin renglones ni teléfono. |
| Entrega publicada | `plan.rs:138` `PublishedItem {id, kind, storeId, storeName, text, saleId, saleRef, amountDue, position}` | `id` = `delivery_uuid(worker, sale, weekday)` determinista (`plan.rs:270`). |
| Consulta de entregas | `service.rs:156-192` `driver_deliveries` (hoy..hoy+6, orden de parada); `to_delivery_entry` `service.rs:334` | `amount_due` = total − pagos − fiado activo. |
| Ya entregadas | `publish.rs:134` `result_status != "delivered"` | Una entrega `delivered` sale del archivo. |
| Capacidades PC | `capabilities.rs:56-79` | `fiados, saleEdits, returnAttribution, regret` siempre; `relayAutoLink` solo encendida. Prueba dorada `publishes_the_agreed_object` (:82-89). |
| Capacidades celular | `pcCapabilities.ts:7-52` | `fractionalSales` y `relayAutoLink` fuera de `CAPABILITY_NAMES`; `parseCapabilities` solo acepta `1`/`true`, claves propias. |
| Parser de entrada | `agenda.ts:84-114` `parseEntry` | Ignora campos desconocidos; entrada mala se omite; límites 200/día, 1000 total. |
| Resultado del celular | `utils/deliveryResults.ts:62-72` `toExportDelivery`; tabla local `mobileDb.ts:240-251` | `id, saleId, status, reason, note, at, collected`. |
| Resultado en el PC | `plan.rs:373` `validate_result`; `results.rs:68-159` | `INSERT … ON CONFLICT (id) DO NOTHING`; rechazos en `delivery_result_rejections` → `deliveryResultStates`. Máx. 500 por jornada (`plan.rs:14`). Solo ventas `completed` (`results.rs:~101`). |
| Datos de tienda | `snapshot.rs:42-52, 180-194` | `customers.phone`, `latitude/longitude` (con respaldo en `workday_customers`). |
| Líneas de venta | `006_sales.sql:26-36` `sale_items(id, sale_id, variant_id, quantity INT, unit_price, subtotal…)` + `quantity_milli` (`082_venta_fraccionada.sql:39-44`) | `sale_items.id` sirve de `lineId` estable. |
| Mapas en el celular | `utils/googleMapsRoute.ts` (`buildGoogleMapsRouteSegments`, usado en `WorkerMobilePortal.tsx`) | Reutilizable. |

## 2. Capacidad `deliveryDetail`

**PC (`capabilities.rs`)**
```rust
/// Detalle de entrega (QOE-10): renglones, contacto/mapa y entrega parcial. Apagada = no viaja.
pub const CAP_DELIVERY_DETAIL: u8 = 0;
pub const fn delivery_detail_enabled() -> bool { CAP_DELIVERY_DETAIL == 1 }
// En Capabilities (después de relay_auto_link):
#[serde(skip_serializing_if = "is_off")] pub delivery_detail: u8,
```
Pruebas: JSON dorado apagado idéntico al actual (`{"fiados":1,"saleEdits":1,"returnAttribution":1,"regret":1,"relayAutoLink":1}`); encendido termina en `,"deliveryDetail":1}`.

**Celular (`pcCapabilities.ts`)**: `deliveryDetail: boolean`, `NO_CAPABILITIES`/`ALL_CAPABILITIES` en `false`, `parseCapabilities` con `flag('deliveryDetail')`; **fuera** de `CAPABILITY_NAMES`.

Semántica: **encendida = el PC (a) publica el detalle y (b) sabe validar/guardar `partial`.** El celular solo emite `partial` si la capacidad guardada (`meta`, `parseStoredCapabilities`) está encendida **al exportar**.

## 3. Contrato en `agenda.json` (solo con `deliveryDetail=1`; ausente = celular viejo igual que hoy)

Campos **opcionales** en entradas `kind:"delivery"` dentro de `weeks["1".."7"]`:

| Campo | Tipo | Regla | Nota |
|---|---|---|---|
| `items` | array ≤ 60 | solo entregas de hoy y mañana (hora Colombia); ausente en el resto | renglones |
| `items[].lineId` | string ≤ 64 | `sale_items.id` como texto; único en la entrega | clave del parcial |
| `items[].productId` | string ≤ 64, opcional | id del producto del PC | para sumar la carga |
| `items[].name` | string ≤ 120 | nombre + presentación | |
| `items[].quantity` | entero 1..1 000 000 | valor de la columna entera `sale_items.quantity` | mismo nombre que `ReturnValidationItem` |
| `items[].quantityMilli` | entero, opcional | **solo si no es múltiplo de 1000** | mismo criterio que `acceptedQtyMilli` |
| `phone` | string 7–20, opcional | `customers.phone` limpio | |
| `address` | string ≤ 200, opcional | `customers.address` (municipio al final: `utils/municipios.ts`) | |
| `latitude`, `longitude` | número, **ambos o ninguno** | −90..90 / −180..180 | nombres de `route_stores` |
| `itemsTruncated` | `true`, opcional | solo si el pedido tiene > 60 renglones | aviso «ver pedido completo en el PC» |

Ejemplo:
```json
{
  "id": "5b8f3a1e-6c1d-5d7a-9a3e-0c1f2b3a4d5e", "kind": "delivery",
  "storeId": "112", "storeName": "Tienda La Esperanza",
  "saleId": "4821", "saleRef": "F-000312", "amountDue": 18500000, "position": 3,
  "phone": "3000000001", "address": "Calle 1 # 2-01, Centro, Zona Demo",
  "latitude": 4.60971, "longitude": -74.08175,
  "items": [
    { "lineId": "9911", "productId": "47", "name": "Arroz 500 g (caja x24)", "quantity": 3 },
    { "lineId": "9912", "productId": "52", "name": "Aceite 1 L", "quantity": 2, "quantityMilli": 2500 }
  ]
}
```
Raíz: `"capabilities": {"fiados":1,"saleEdits":1,"returnAttribution":1,"regret":1,"relayAutoLink":1,"deliveryDetail":1}`.

`amountDue` sigue en centavos enteros (`agenda.ts:67` `MAX_AMOUNT`). No viaja precio por renglón.

**Tamaño [S, medir]:** entrega con 10 renglones ≈ 1,0–1,3 KB. 31 entregas/día con detalle hoy+mañana ≈ 80 KB: cabe en 512 KB. Peor caso (200/día × 2 días) ≈ 520 KB **no cabe** → regla del PC: si el archivo > 400 KB, quitar `items` de mañana, luego de las entregas de hoy más lejanas en la ruta (nunca recortar entregas, solo detalle). Prueba obligatoria. Además `MAX_ENTRIES_TOTAL=1000` (`agenda.ts:68`).

**Huella:** `items` entra en el JSON y en la huella (se excluye `updatedAt`, `plan.rs` ~335). Orden de `items` determinista (`sale_items.id` asc). Sin cambios → mismos bytes.

## 4. Contrato en la jornada (celular → PC)

Cada `deliveryResults[]` (hoy `{id, saleId, status, reason?, note?, at, collected?}`) admite, **solo si `deliveryDetail` está encendida en el celular**:

| Campo | Tipo | Regla |
|---|---|---|
| `partial` | `true` | solo con `status:"delivered"`; con `not_delivered` el PC lo ignora (como descarta `collected`, `plan.rs` «Cobrar algo que no se entregó…») |
| `items` | array 1..60 | obligatorio si `partial:true` |
| `items[].lineId` | string | debe existir en la venta; sin repetidos |
| `items[].delivered` | entero ≥ 0 | unidades enteras entregadas |
| `items[].deliveredMilli` | entero ≥ 0, opcional | exacto si fraccionada; si viene manda |
| `note` | ≤ 500 | el celular **sigue** escribiendo «Faltó: 1 Arroz…» (sirve al PC viejo y al humano) |

```json
{ "id": "0d7c1f2e-0000-4000-8000-00000000abcd", "saleId": "4821", "status": "delivered", "partial": true,
  "items": [ {"lineId":"9911","delivered":2}, {"lineId":"9912","delivered":0} ],
  "note": "Faltó: 1 Arroz 500 g; 2,5 Aceite 1 L", "at": "2026-12-24T15:02:11Z", "collected": 12000000 }
```

**Validación en el PC (`validate_result`, rama nueva; error = se rechaza esa entrega con motivo, la jornada sigue):**
1. `partial` con `status != delivered` → se ignora `partial/items`.
2. `partial:true` sin `items` o > 60 → «Entrega parcial sin renglones válidos».
3. `lineId` inexistente en esa venta o repetido → «El pedido cambió: renglón X no existe» (vuelve en `deliveryResultStates`; «Marcar de nuevo»).
4. Entregado (milésimas) en `0..=pedido` por línea; si no → «No se puede entregar más de lo pedido».
5. Al menos una línea con entregado < pedido; si no → «Parcial sin faltantes» (el celular lo valida antes).
6. `collected` conserva su regla (entero ≥ 0, ≤ 1e12; no se compara con `amountDue`, hoy tampoco).
7. El PC guarda copia de lo pedido por línea al importar (`ordered_milli`): editar la venta después no cambia el registro.

**Idempotencia / orden:** clave = `id` UUID; `ON CONFLICT (id) DO NOTHING` (`results.rs`): reenviar no duplica; mismo `id` con otro `items` → gana el primero (el celular edita la fila local mientras `sent_export_id IS NULL`, `mobileDb.ts:1610-1618`). Resultados distintos de la misma venta: vale el más reciente por `at, received_at` (subconsulta `result_status`, `service.rs:~178`). Venta aún inexistente: `rejections::mark_stored_later` cubre el reintento.

## 5. PC: almacenamiento (migración aditiva, número a pedir)
```sql
ALTER TABLE delivery_results
  ADD COLUMN IF NOT EXISTS partial       BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS partial_items JSONB;  -- [{lineId, name, ordered_milli, delivered_milli}]
```
Sin índice nuevo. Sin tocar `sales`/`sale_items`/`fiados`/inventario. El `INSERT` de `results.rs` suma dos columnas. La pantalla Entregas muestra «Parcial» y faltantes; el administrador ajusta a mano.

## 6. Qué hace el celular si falta algo (nunca romper)

| Falta | Comportamiento |
|---|---|
| `capabilities.deliveryDetail` | No emite `partial`, sin botón de parcial ni renglones: igual que hoy. |
| `items` ausente (día lejano / recorte) | Fila como hoy + «Detalle del pedido: se carga el día antes». La carga muestra «incompleta: faltan N pedidos». |
| Línea inválida | Se omite la línea, se cuenta («N renglones no legibles») y se **deshabilita** el parcial de ese pedido. |
| `phone` ausente/inválido | Sin «Llamar». |
| Coordenadas ausentes o solo una | «Abrir en Maps» por `address` (texto); sin `address`, sin botón. |
| `quantityMilli` ausente | Cantidad = `quantity`. |
| `itemsTruncated` | Aviso y parcial deshabilitado. |
| Campos desconocidos | Ignorados. |

## 7. Lo que NO viaja (cálculo local)
* **Carga del camión:** suma por `productId` (o `name`) de `items` de entregas **no entregadas** del día, en milésimas enteras; lo entregado baja la carga, lo parcial resta lo entregado. `utils/truckLoad.ts` puro (vitest con fracciones).
* **Resumen de cierre:** entregadas / parciales / no entregadas por motivo (`DELIVERY_REASON_LABEL`) / cobrado vs por cobrar (`collected` vs `amountDue`), de `delivery_results` locales + agenda; pesos enteros sin redondeo. Funciona hoy sin PC nuevo.

## 8. Pruebas de contrato cruzado necesarias
1. **PC golden `agenda.json`:** apagada = idéntico a hoy; encendida con 0, 1, 10 renglones; fraccionado; sin teléfono/coordenadas; coordenadas a medias no se publican; huella estable; recorte > 400 KB; detalle solo hoy/mañana.
2. **Fixtures compartidos** en ambos repos (`agenda-deliveryDetail-on.json`, `agenda-old.json`) [S: mecanismo de los contract tests `test:worker` no inspeccionado]: `parseAgenda` los lee, línea mala se degrada, > 512 KB lanza `AgendaError`.
3. **Celular → PC:** el JSON de `toExportDelivery` con parcial se valida con `validate_result` usando el **mismo fixture**: ok, exceso, `lineId` ajeno, repetido, sin faltantes, `partial` con `not_delivered`.
4. **BD PC:** guardar parcial; reenvío no duplica; mismo `id` otro `items` → gana el primero; venta editada después no cambia `ordered_milli`; venta anulada → rechazo; **ninguna** fila de `sales`, `sale_items`, `sale_payments`, `fiados`, stock ni caja cambia.
5. **Compatibilidad:** PC nuevo + APK viejo (`parseEntry` viejo con fixture nuevo); PC viejo + APK nuevo (sin capacidad no emite `partial`: un PC viejo lo guardaría como entrega completa, es el riesgo evitado); capacidad que se apaga después → manda la última agenda.
6. **Dinero:** carga/resumen en enteros; `collected == amountDue`; suma de 31 entregas = total del día; `amountDue` ausente sin `NaN`.
7. **Rendimiento:** consulta de renglones **una** por publicación (`WHERE sale_id = ANY($1)`), no N+1; parseo de 1000 entradas con 10 renglones < 100 ms [S].

## 9. Reparto de pasos (tamaños)
| # | Paso | Dónde | Tamaño | Depende |
|---|---|---|---|---|
| D1 | `CAP_DELIVERY_DETAIL` + campo `skip_serializing_if` + pruebas doradas | PC (Rust) | S | — |
| D2 | `DeliveryEntry`/`PublishedItem` con `items/phone/address/latitude/longitude`; consulta única; ventana hoy+mañana; recorte; golden/huella | PC | M | D1 |
| D3 | Migración `partial/partial_items` + `validate_result` + `results.rs` + pruebas BD | PC | M | número de migración |
| D4 | Pantalla Entregas: «Parcial» y faltantes | PC (TS) | S | D3 |
| D5 | `pcCapabilities.ts` + `agenda.ts` (`AgendaEntry` ampliada, `parseEntry`) + fixtures | Celular (TS) | S | D1/D2 |
| D6 | UI renglones en `AgendaSection`, Llamar / Maps, `truckLoad.ts` + tarjeta «Carga del camión» | Celular | M | D5 |
| D7 | Parcial: UI en `DeliveryActions.tsx`, columnas locales (migración versionada de `mobileDb`), `toExportDelivery`, gating | Celular | M | D5, D3 |
| D8 | Resumen de cierre del día | Celular | S | independiente |
| D9 | Pruebas cruzadas (§8) y encender `CAP_DELIVERY_DETAIL=1` | ambos | M | todo |

Orden: D8 y D1 → D2 → D5/D6 → D3 → D7 → D4 → D9. Encender la capacidad **al final**, con el APK integrado.

## 10. Riesgos
* **Alto:** PC viejo recibe `partial` y lo guarda como completa → gating + nota textual.
* **Medio:** tamaño de `agenda.json` y tope 1000 entradas si un entregador tiene > 140 entregas/día.
* **Medio:** pedido editado entre publicación y entrega (`sale_edits`) → `lineId` desaparece: rechazo claro + «Marcar de nuevo».
* **Medio:** `quantity` entero vs milésimas (082): confirmar cuál deriva la columna entera [S: vi `qty_milli_floor/ceil` en `082:25-28`, no su uso]; el contrato usa `quantityMilli` cuando importa.
* **Bajo:** teléfonos de formato libre.
* La entrega **no descuenta stock ni deuda**: decirlo en pantalla («solo registro»).

## 11. No probado
Nada se compiló ni ejecutó; sin pantalla real ni Android. Tamaños y tiempos son estimaciones.
