# T2 — QoE del entregador: simulación de una semana y propuesta de contrato

Base de lectura: celular `feat/movil-integracion` (eb61b27) y PC `feat/pc-integracion` (b77679d). Solo lectura; no ejecuté la app ni las pruebas.
Marcas: **[verificado: archivo:línea]** · **[deducido]** · **[supuesto]**. Lo marcado «simulación» son cuentas mías sobre el escenario pedido, no mediciones.

## Qué leí (y qué no)
Leído completo: `src/utils/agenda.ts`, `src/utils/deliveryStates.ts`, `src/components/informes/DeliveryActions.tsx` (celular) y `src-tauri/src/modules/agenda/plan.rs` (PC, incluidas sus pruebas).
NO leído: `src/utils/deliveryResults.ts` (la validación `validateDelivery`), `agenda/service.rs` y `agenda/publish.rs` del PC (de dónde salen las entregas y su orden), `deliveries/service.rs`, `mobileDb.ts`. Donde dependo de eso lo marco [supuesto].

## 1. Lo que el entregador recibe hoy (agenda.json)
Cada entrega es un `PublishedItem` con solo: `id`, `kind="delivery"`, `storeId`, `storeName`, `saleId`, `saleRef`, `amountDue` (centavos, solo si > 0) y `position` [verificado: plan.rs:138-154 y 276-289]. El celular valida lo mismo [verificado: agenda.ts:17-28].
No viaja: renglones del pedido, cantidades, dirección, teléfono, notas del cliente, peso o volumen, ventana horaria, ni coordenadas.
El `id` de la entrega es estable (UUID v5 de trabajador + venta + día), así que el archivo no cambia sin cambios reales [verificado: plan.rs:257-264].
Límites: 200 entradas por día y 1000 por semana en el celular [verificado: agenda.ts:49-50]; el archivo completo no puede pasar de 512 KB [verificado: agenda.ts:48]. 31 entregas por día caben de sobra.

## 2. Lo que el entregador puede registrar hoy
Dos botones: «Entregado» y «No entregado» [verificado: DeliveryActions.tsx:105-106].
- Entregado: un solo campo opcional, «Monto cobrado», con el atajo «Cobré el total» [verificado: DeliveryActions.tsx:114-124]. NO muestra campo de nota.
- No entregado: motivo (lista de 5: `closed`, `absent`, `rejected`, `no_stock`, `other`) y nota (≤ 500 caracteres) [verificado: plan.rs:16 y 15; DeliveryActions.tsx:126-138]. La nota solo se pide en «otro» [deducido: la etiqueta cambia en la línea 135; la regla real está en `validateDelivery`, no leída].
- El resultado viaja con `id`, `saleId`, `status`, `reason`, `note`, `at`, `collected` [verificado: plan.rs:337-345]. El PC descarta `collected` si no se entregó [verificado: plan.rs:413].
- Si el PC no pudo guardar un resultado, lo devuelve en `deliveryResultStates`; el celular lo marca en rojo y NO lo reenvía solo [verificado: deliveryStates.ts:1-6 y 76-77].
- «No vende ni toca inventario; solo anota qué pasó con la entrega» [verificado: DeliveryActions.tsx:22].

## 3. Pasos y toques por entrega (simulación)
| Caso | Toques mínimos | Detalle |
|---|---|---|
| Entregado, sin anotar cobro | 2 | «Entregado» → «Guardar entregado» |
| Entregado, cobro total | 3 | + «Cobré el total» |
| Entregado, cobro parcial o distinto | 3 + teclear | monto escrito a mano (teclado decimal) |
| No entregado, cliente cerrado | 4 | «No entregado» → abrir lista → elegir «closed» → «Guardar» |
| No entregado, «otro» | 5 + teclear | + nota |
Todo según los botones del componente [verificado: DeliveryActions.tsx:46-77 y 102-145]; el conteo exacto de toques de la lista desplegable depende del teléfono [supuesto].

## 4. Simulación: 1 entregador, 1 semana, 31 pedidos/día, 3 imprevistos
Supuesto de partida: lunes a sábado, 6 días × 31 = 186 entregas; 183 normales y 3 imprevistos.
- Entregas normales cobradas completas: 183 × 3 toques = **549 toques** (o 366 si no anota cobro).
- Imprevisto 1, cliente cerrado (lunes, entrega 12): 4 toques. La entrega queda `not_delivered` con `entryDay` = lunes, que solo cierra ESE día [verificado: agenda.ts:256-258; DeliveryActions.tsx:14-20]. El martes NO reaparece sola: la lista «atrasado» solo muestra lo no hecho, y esta ya cuenta como hecha para el lunes [verificado: agenda.ts:219-225]. Para que vuelva, el administrador debe reprogramarla en el PC y republicar [deducido; el flujo de reprogramación del PC no lo leí]. **Riesgo: un pedido no entregado desaparece de la lista del entregador si nadie lo reprograma.**
- Imprevisto 2, entrega parcial (miércoles): **no existe**. El entregador solo puede marcar «Entregado» (y todo el pedido figura entregado) o «No entregado». En «Entregado» no hay campo de nota ni renglones [verificado: DeliveryActions.tsx:114-139]. Lo único anotable es un cobro menor al total, sin explicación. El PC no sabe qué faltó.
- Imprevisto 3, devolución del pedido (viernes): si el cliente lo rechaza en la puerta, se marca `not_delivered` con motivo `rejected` (4 toques). La mercancía vuelve al camión, pero NO hay forma de registrar que regresó ni cuántas unidades; la devolución con informe es un flujo aparte del vendedor [verificado: DeliveryActions.tsx:22; el flujo de `returnReports` no lo leí en detalle]. Si el pedido ya se marcó «Entregado» y luego el cliente lo devuelve, y ya se envió a la oficina, **el botón «Cambiar» desaparece** [verificado: DeliveryActions.tsx:94-97]: solo se puede corregir si el PC lo rechazó («Marcar de nuevo»).
- Total semanal estimado: unos 560 toques sin contar dedos equivocados, más 3 pedidos con información incompleta en el PC.

## 5. Lo que le falta al entregador (por prioridad)
1. 🔴 **Entrega parcial** (sin soporte; el PC no sabe qué se dejó ni qué se llevó de vuelta).
2. 🔴 **Corregir un «Entregado» ya enviado** (no hay «Cambiar»; un toque equivocado queda en el PC) [verificado: DeliveryActions.tsx:94-97].
3. 🟡 **Renglones del pedido** (qué lleva cada entrega): hoy solo ve cliente, referencia y monto.
4. 🟡 **Carga total del camión** del día (cuántas unidades de cada producto cargar): el PC no la publica.
5. 🟡 **Orden de ruta explícito**: la posición va de 1 a n y las entregas van primero, antes de visitas y tareas [verificado: plan.rs:266-305]; de dónde sale su orden entre entregas no lo leí [supuesto].
6. 🟡 **Reprogramación visible** de lo no entregado (que no desaparezca; ver imprevisto 1).
7. 🟢 **Evidencia** de entrega (foto, firma o código): no existe; solo hay `at` y `collected`.
8. 🟢 **Dirección y teléfono** del cliente en la tarjeta.

## 6. Propuesta de contrato con el PC (para backlog)
Reglas: todo campo NUEVO es aditivo y opcional; un PC viejo no los envía y un celular viejo los ignora; cada capacidad se declara en `capabilities` (`docs/CONTRATO-CAPACIDADES.md`, citado en agenda.ts:43). Dinero en enteros y cantidades en milésimas, como en el resto del proyecto.

| # | Campo nuevo | Dirección | Qué lleva | Esfuerzo |
|---|---|---|---|---|
| C1 | `lines[]` en cada entrega de `agenda.json` | PC → celular | `{ variantId, name, qtyMilli, fractional }` | M |
| C2 | `truckLoad[]` por día en `agenda.json` | PC → celular | totales por producto del día (`variantId`, `name`, `qtyMilli`) | M |
| C3 | `routeOrder` y `address`, `phone`, `notes` por entrega | PC → celular | texto limpio y limitado | S |
| C4 | `status = "partial"` en `deliveryResults` | celular → PC | agrega `deliveredLines[] { variantId, qtyMilli }` y `note` | L (toca inventario y cobro) |
| C5 | `reason` nuevos: `partial`, `returned_to_truck` | celular → PC | ampliar `REASONS` (hoy 5, plan.rs:16) | S |
| C6 | `correction` de un resultado ya enviado | celular → PC | `supersedes: resultId` | M (idempotencia: orden y duplicados) |
| C7 | `reschedule` solicitado | celular → PC | `requestedDay`, sin aplicarlo solo | S |
| C8 | `evidence` | celular → PC | `{ kind: "photo"|"signature", hash }` sin binarios | L |
Riesgo de tamaño: añadir `lines[]` a 200 entregas por día puede acercarse al tope de 512 KB del archivo (agenda.ts:48) [deducido: depende de líneas por pedido]. Hay que fijar un máximo de renglones por entrega o publicar `lines` en un archivo aparte.
Riesgo de compatibilidad: la regla de la agenda es «un PC viejo = todo apagado»; las capacidades nuevas deben usar el mismo mecanismo.

## 7. Esfuerzo y orden sugerido
1. C6 (corregir un enviado) y C5 (motivos nuevos): corto y quita el dolor más grande. **S–M**.
2. C3 (orden y dirección) + C1 (renglones): da valor visible sin tocar inventario. **S + M**.
3. C2 (carga del camión): útil para cargar bien por la mañana. **M**.
4. C4 (parcial): el cambio más valioso y el más delicado, porque mueve stock y cobro; diseñarlo junto con la venta fraccionada (cantidades en milésimas). **L**.
5. C7 y C8 después.

## 8. Qué NO pude comprobar
Cómo el PC calcula el orden y el día de cada entrega; si `validateDelivery` exige motivo siempre; qué pasa con el cobro parcial en la contabilidad del PC; el comportamiento real en pantalla (no se ejecutó la app).
