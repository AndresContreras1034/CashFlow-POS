# Lista de verificación para ACTIVAR capacidades (lado PC) — 2026-12-24

**Nada se activa con este documento.** Es la lista que hay que recorrer, capacidad por capacidad, antes de cambiar
una constante a `1`/`true`. Las cuatro nacen apagadas y con prueba de que apagadas no cambian ni un byte de lo que
el PC publica.

| Capacidad | Dónde se enciende | Qué publica el PC al encenderla | Rama / estado |
|---|---|---|---|
| `deliveryDetail` | `agenda/capabilities.rs` → `CAP_DELIVERY_DETAIL` | en `agenda.json`: por entrega `phone`, `address`, `latitude/longitude`, `items[]` (+`itemsTruncated`) y la capacidad en `capabilities` | `feat/pc-entregador-detalle` (migración 091) |
| `rolePerDay` | `agenda/capabilities.rs` → `CAP_ROLE_PER_DAY` | `dayRoles` en la raíz de la agenda (solo con ≥ 1 fila) y `role` base para celulares viejos | `feat/pc-rol-por-dia` (migración 092) |
| `appliedThrough` | `workday_import/applied.rs` → `APPLIED_THROUGH_ENABLED` + anunciar en `capabilities.rs` | campo `applied_through: {deviceId: N}` en el inventario (misma transacción que las existencias) | `feat/pc-adm11-aplicado-hasta` (sin migración) |
| `openCredit` | `workday_import/open_credit.rs` → `OPEN_CREDIT_ENABLED` + anunciar en `capabilities.rs` | campo `open_credit_sale_ids: [..]` en el inventario | `feat/pc-esc03-fiados-abiertos` (sin migración) |

Regla común del contrato: **el PC declara lo que entiende; el celular solo emite lo que el PC declaró** (`capabilities`
de `agenda.json`). Por eso el orden de encendido es siempre: (1) celular nuevo que ya LEE el campo en producción →
(2) PC lo publica. Encender primero el PC solo es seguro si el celular viejo ignora campos desconocidos (punto A de abajo).

## A. Verificaciones comunes (las cuatro)

- [ ] **Celular viejo recibe un campo nuevo.** Hay que demostrar con el parser REAL del celular (no con el del PC) que
  ignora claves desconocidas en `agenda.json` (`dayRoles`, `items`, `phone`…) y en el inventario (`applied_through`,
  `open_credit_sale_ids`) y que `capabilities` con claves nuevas no rompe la lectura. Existe prueba cruzada para
  `deliveryDetail` y `rolePerDay` (`503d102`, archivos reales del PC leídos por el celular). **Falta** para
  `appliedThrough` y `openCredit` (ver C y D).
- [ ] **Celular nuevo y capacidad apagada.** El celular no debe emitir lo nuevo (`partial`, rol por día…). El PC ya es
  tolerante al revés: `agenda/results.rs` acepta `partial` aunque la capacidad esté apagada (lo valida y guarda, nunca
  toca ventas/stock/fiados/caja), y un archivo de inventario sin los campos nuevos es válido. Falta una prueba cruzada
  con el APK integrado: «capacidad ausente → el celular se comporta como antes».
- [ ] **Huella de la agenda.** Con la capacidad apagada `agenda.json` es byte a byte el de siempre
  (`capabilities::tests` y las pruebas de `outputs`). Al encender, el cambio de huella hace que los celulares
  re-descarguen la agenda: avisarlo (una vez, en horario sin reparto).
- [ ] **Una sola constante.** Encender = cambiar UNA constante + actualizar la prueba que fija el JSON de
  `publishes_the_agreed_object` (diff de una línea, revisable). Nunca por configuración ni por la base.
- [ ] **Reversible.** Apagar de nuevo deja el archivo idéntico al de antes aunque haya datos guardados (filas de
  `worker_day_roles`, `partial` guardados): comprobado por pruebas de «apagada con datos».
- [ ] **Tamaño.** La agenda con detalle pasa de 400 KB → el PC quita detalle (mañana primero, paradas lejanas primero),
  nunca entregas. Medir con una ruta real de 60 paradas × 60 renglones antes de encender.
- [ ] **Respaldo.** Antes de encender en el PC del cliente hacer un respaldo manual (las migraciones 091/092 ya se
  aplican al actualizar, la capacidad no necesita migración propia).

## B. `deliveryDetail` + entrega parcial (QOE-10) y `rolePerDay` (ROL-01/02)

- [ ] **Prueba cruzada celular→PC de `partial`:** archivo de resultado real con `partial.items[]` (con `lineId` que ya
  no existe, con exceso, sin faltantes, `no_entregado` con parcial) → el PC rechaza/ignora igual que en
  `delivery_detail_integration` (idempotente por id, gana el primero).
- [ ] **Qué ve un celular viejo de `rolePerDay`:** la raíz conserva `role` (= `deliverer` solo si TODOS los días
  efectivos lo son; si no `seller`). Verificar con el parser viejo que un trabajador «mixto» sigue viendo sus visitas
  y que sus entregas no desaparecen (las entregas nunca se ocultan por rol).
- [ ] **Nómina/atribución intactas:** `rolePerDay` no cambia ventas, nómina ni atribución (prueba de instantáneas
  existente); repetirla con el archivo final.
- [ ] **Interacción entre las dos:** `deliveryDetail` + `rolePerDay` encendidas a la vez producen un `agenda.json`
  válido y menor a 400 KB (prueba combinada que NO existe aún: **falta**).
- [ ] **Pantalla:** «Hoy trabaja como» y «Entrega parcial» con feedback en el botón y sin doble clic (cubierto por
  `AgendaTab.test.tsx`; ampliar si cambia).

## C. `appliedThrough` (ADM-11 fase 2)

- [ ] **Prueba cruzada que falta:** fixture en `tests/data/cross/` con el inventario CON `applied_through` + prueba en
  el celular (parser real) de que lo lee y, sin él, usa la regla por jornada de siempre.
- [ ] **Consistencia con las existencias:** el valor se calcula en la misma transacción REPEATABLE READ que el stock
  (hay prueba); repetirla con importación concurrente (una jornada llegando mientras se exporta).
- [ ] **Conservador por diseño:** N nunca oculta una venta sin aplicar (tramo continuo 1..N, hueco o rechazada lo
  cortan). Verificar con datos reales del cliente que N no queda siempre en 0 (celulares que no numeran desde 1).
- [ ] **Qué hace el celular nuevo con la capacidad apagada:** usa solo `applied_shift_ids/applied_before/
  unapplied_sale_ids` (regla actual). Confirmar en el APK integrado.
- [ ] **Anunciar la capacidad** en `capabilities.rs` (lo hace la coordinación) en el MISMO cambio que enciende la
  constante, con la prueba del JSON.

## D. `openCredit` (ESC-03)

- [ ] **Prueba cruzada que falta:** igual que C, con `open_credit_sale_ids` (ventas con fiado de saldo > 0; anuladas
  y pagadas fuera).
- [ ] **Depende de la corrección H1** (`fix/pc-void-sale-fiado`): antes, anular una venta dejaba su fiado activo y
  habría aparecido como «fiado abierto» de una venta inexistente; con H1 integrada el fiado se anula con la venta.
  No encender sin H1.
- [ ] **El celular nunca archiva una venta cuyo id esté en la lista**, y si la lista falta (celular viejo/PC viejo)
  no archiva a fiado: confirmar en el APK (el riesgo del caso contrario es perder la referencia de una deuda viva).
- [ ] **Tamaño del campo:** con 3 000 tiendas y miles de fiados activos la lista crece; medir el inventario completo
  (hoy 35–46 ms, `AUDITORIA-ESCALA`) con 40 000 fiados antes de encender.
- [ ] **Abonos:** un abono que salda el fiado debe sacar la venta de la lista en el siguiente inventario (prueba
  existente en `applied_progress_integration`; repetir con anulación de abono).

## E. Orden recomendado de encendido (uno por vez, con respaldo y una jornada de observación)

1. `rolePerDay` (bajo riesgo, sin tocar dinero), 2. `deliveryDetail`, 3. `appliedThrough`, 4. `openCredit` (el último:
   depende de H1 y del archivado del celular). Entre uno y otro: una jornada completa con el APK real y revisión de
   «Auditoría» (errores) y del estado de sincronización.

## F. Qué falta construir antes de poder marcar esta lista (resumen)

1. Fixtures cruzadas y pruebas del celular para `appliedThrough` y `openCredit` (C, D).
2. Prueba combinada `deliveryDetail` + `rolePerDay` (tamaño y validez).
3. Prueba con el APK integrado: «capacidad ausente → comportamiento anterior».
4. Medición de tamaño de agenda e inventario con volumen real.
