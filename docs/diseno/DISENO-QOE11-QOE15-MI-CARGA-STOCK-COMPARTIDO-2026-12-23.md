# Diseño: QOE-11 «Mi carga» y QOE-15 stock compartido entre celulares

Fecha: 2026-12-23 · Agente PC (solo diseño, **sin código**). **[V]** = leído en código; **[S]** = supuesto.
Ambos dependen de saber **hasta qué venta de cada celular ya incluyó el PC** en las existencias (ADM-11 fase 2, «aplicado por N/M»).

## 1. Lo que el PC ya dice hoy [V: `sales/workday_import/snapshot.rs`]
El inventario que recibe cada celular trae, junto a `products[].stock`:
* `applied_shift_ids` (jornadas ya incluidas, ventana de 120 días) y `applied_before` (marca de agua para las anteriores);
* `partial_shift_ids` y `unapplied_sale_ids` (ventas rechazadas que el celular debe **seguir restando**);
* `snapshot_id`, que el celular devuelve en cada jornada.
Es decir: el PC sabe **por jornada**, no por venta de cada celular, hasta dónde llegó; las ventas sueltas dentro de una jornada aplicada se consideran aplicadas, salvo las de `unapplied_sale_ids`.

## 2. QOE-11 «Mi carga» (por trabajador)
**Qué es:** lo que el vendedor/entregador lleva consigo = existencias base del inventario recibido **menos** lo que ya vendió él y el PC aún no incluyó. Es un número local.
* **Cálculo en el celular** (sin contrato nuevo): `carga(variante) = stock_inventario − Σ ventas propias NO cubiertas por el inventario` (cubierta = su jornada ∈ `applied_shift_ids`/`applied_before` y su `sale_id` ∉ `unapplied_sale_ids`) [S: es lo que el celular ya hace para avisar de stock; confirmar en `stock` de `snapshot_products`].
* **Lo que falta del PC (opcional, S):** un inventario **por vendedor** (hoy el inventario es único y las «tiendas por vendedor» van en `route_stores`). Para «carga asignada por el administrador» haría falta una tabla `worker_loads(worker_id, variant_id, qty)` y publicarla en el inventario de ese vendedor (campo aditivo `load` + capacidad `workerLoad`, apagada). **Decisión por defecto:** NO crear carga asignada; «Mi carga» = existencias visibles del celular.
* Pantalla: lista por producto con «tengo N» y alerta de poco stock; la carga **no bloquea** ventas.
* Dinero: solo cantidades enteras/milésimas; sin importes.

## 3. QOE-15 stock compartido entre celulares
Idea del dueño (§26): cada celular publica un **contador acumulado firmado** de lo vendido por variante desde el inventario base; los demás restan. `stock visible = base − propio − Σ contadores ajenos`.

### 3.1 Contrato propuesto (aditivo, capacidad `sharedStock` APAGADA)
* Mensaje `stockCounter` (relé 1.4 o Drive): `{deviceId, workerId, snapshotId, seq, at, sold: {barcode: milli}}`, firmado con la clave del celular (misma firma de la jornada). `seq` crece por celular; vale el **último** por celular (idempotente y sin orden).
* **Reinicio:** al recibir un inventario nuevo (`snapshot_id` distinto) el contador se reinicia a lo vendido **después** de lo que ese inventario ya incluyó (`applied_*`/`unapplied_sale_ids`): por eso depende de ADM-11 fase 2.
* El PC **no está en el camino**: no valida el contador; solo registra (opcional) para auditoría. Aviso, **no bloqueo**: dos celulares pueden vender la última unidad en el mismo intervalo.

### 3.2 Por qué hace falta ADM-11 fase 2 («aplicado por N/M»)
Hoy, si el PC recibe la jornada A de un celular pero no la de otro, el inventario siguiente ya descuenta A. El contador del celular A debe **dejar de restarse** a los demás justo cuando el inventario lo incluye; sin una marca por celular (`applied_through[deviceId] = seq|última venta`), se restaría dos veces. **Solución mínima [S]:** añadir al inventario `applied_through: {deviceId: lastSaleLocalId}` (aditivo, solo con la capacidad) calculado desde `imported_workday_sales.source_local_id` por dispositivo.

### 3.3 Riesgos
| Riesgo | Mitigación |
|---|---|
| Contar dos veces (contador + inventario nuevo) | `applied_through` por dispositivo + reinicio por `snapshot_id`; prueba cruzada con jornadas fuera de orden. |
| Contador de un celular perdido/desactualizado | Cada celular sigue con su último dato; se muestra «actualizado hace N min». |
| Falsificar un contador | Firma por dispositivo; el celular solo acepta dispositivos vinculados (lista que ya viaja en el pareado). |
| Cambiar dos contratos a la vez con F-13 | Orden: **después** de activar venta fraccionada; cantidades en milésimas desde el día uno. |
| Inventario con presentaciones (cajas) | El contador va en unidades base (`units` del inventario). |

### 3.4 Pruebas
1. Dos celulares venden la misma variante; el tercero ve `base − A − B`.
2. Llega un inventario que ya incluye a A: A deja de restarse, B sigue; sin doble descuento al peso/unidad.
3. Contador viejo (seq menor) ignorado; mensaje repetido idempotente.
4. Relé caído: nadie se bloquea. Fracciones (2,5) exactas en milésimas.
5. Celular viejo ignora todo (capacidad ausente).

## 4. Orden y tamaño
1. **ADM-11 fase 2** (PC **M**): `applied_through` por dispositivo en el inventario, capacidad apagada, pruebas con jornadas fuera de orden.
2. **QOE-11** (celular **S**): «Mi carga» local, sin contrato.
3. **QOE-15** (celular **L** + relé **M**): contador, buzón, reinicio y aviso. 4–6 h según el backlog, más pruebas cruzadas.
No se enciende ninguna capacidad hasta tener el APK integrado.

## 5. No verificado
No se ejecutó nada; `applied_through` y el mensaje `stockCounter` son **propuestas**. Falta confirmar con el código del celular cómo calcula hoy el stock visible y el tamaño real del contador.
