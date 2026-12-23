# QoE del TRABAJADOR de ruta y del ENTREGADOR (celular) — F-03, agente 2

Fecha: 2026-12-23 · Rol del agente: diseño/QoE, **solo lectura** (no se creó worktree, no se editó código, no se compiló ni se ejecutó la app ni se tocó ninguna base).
Base leída: `wt-movil-integracion` (`feat/movil-integracion`) y `wt-pc-integracion/docs/` (CONTRATO-VENTAS-DEVOLUCIONES-EDICION, AGENDA-TRABAJADORES, GUIA-PRUEBAS-MANUALES, DISENO-VENTA-FRACCIONADA).
Datos simulados: `C:\Users\AndresContreras\Downloads\Proyectos-codigo\simulacion-qoe\trabajador\` (generador independiente `simulacion-qoe\generar_simulacion.py`, semilla fija).

**Convención de evidencia:** **[V]** = verificado leyendo el código (archivo citado). **[S]** = supuesto (comportamiento humano, tiempos, cosas que dependen de Android real o del PC). Nadie vio una pantalla real: todo lo de «cuánto tarda» es **modelo**, no medición.

---

## 0. Resumen en una página

* Lo que **sí está bien resuelto [V]**: vender offline (todo se guarda en SQLite y sube solo 2–5 min después), un solo botón «Cobrar $X / Fiar $X / Cobrar $X y fiar $Y» que ya dice la plata, catálogo visible sin buscar, tiendas ya atendidas hoy al final de la lista, «Ya salí» con hora, alertas persistentes si falta vincular o hay ventas sin enviar, fiados agrupados por tienda con vencidos, feedback (sonido/vibración) en los botones.
* Lo que **más duele a 50 negocios/día**: (1) **no hay «repetir el último pedido de este negocio»** ni sugerencia de productos por tienda — cada venta se arma de cero (~4 productos, ~15 toques); (2) **el abono es una excursión de ~6 toques** (Inicio → Fiados → buscar sin buscador → abrir cada fiado → monto) y **al llegar a la tienda el celular no avisa que debe plata**; (3) **la lista de tiendas no sigue el orden de la ruta/agenda** y no propone «siguiente»; (4) **nadie le dice al vendedor «tu venta ya llegó al PC»** (no hay marca por venta; el punto de sincronización solo vive en la pestaña «Hoy»); (5) **corregir/devolver/arrepentirse es largo (9–17 toques)** y el «arrepentimiento» no devuelve stock en el acto; (6) **teclado**: la cantidad del carrito es `type="number"` entero sin `inputMode` y la fracción (0,5 / 0,125) hoy es imposible; (7) **el entregador no ve QUÉ lleva el pedido** (el `agenda.json` no trae renglones), no hay orden de ruta ni teléfono/mapa por entrega.
* Modelo de esfuerzo (§2): un día normal de **~50 negocios ≈ 880 toques y ≈ 37 min de pantalla pura** (≈ 16 toques y ≈ 41 s por visita). Con duda, sol, lectura, errores y conversación (×1,5–2) el vendedor gasta **≈ 55–75 min/día mirando y tocando el celular**; el día de feria (130 ventas en una tienda) sube a **≈ 82 min** solo de modelo.
* Top 5 por retorno: **QOE-01 «Repetir último pedido»**, **QOE-02 «Abonar desde el negocio» + deuda visible al llegar**, **QOE-03 «Siguiente negocio» con orden de ruta**, **QOE-04 «Resumen/Cierre del día» + marca «enviada» por venta**, **QOE-05 teclado/cantidad (ya, antes de la venta fraccionada)**.

---

## 1. Qué hay de verdad en el celular (mapa de pantallas)

Pestañas inferiores [V `components/layout/mobileTabs.ts`]: **Inicio** (`/workers`), **Vender** (`/sales`), **Inventario** (`/inventory`), **Historial** (`/sales-history`), **Informes** (`/worker-report`: Resumen, Agenda, Hoy, Semana, Devoluciones, Visita), **Hoy** (`/worker-json`: sincronización). Extras sin pestaña: `/fiados`, `/worker-stores`, `/training`.

| Qué quiere el vendedor | Dónde está hoy | Archivo [V] |
|---|---|---|
| Ver lo vendido hoy | Inicio (héroe «Vendido hoy») y Informes→Hoy | `WorkerMobilePortal.tsx` |
| Escoger tienda | Vender→«¿A qué lugar vas a hacer la venta?» (buscador desde 6 tiendas, chips de municipio, visitadas al final) | `StorePicker.tsx`, `utils/storePicker.ts` |
| Vender | Catálogo plano de productos (+1 por toque) → «Ver carrito» → Pagado/Fiado → botón de cobro | `pages/Sales/Sales.tsx` |
| Fiado / mixta | Botón «Fiado», «¿Cuánto pagó ahora?», vence +7/+15/+30 | `Sales.tsx` ~1124-1182 |
| Cobrar abono | Inicio→Fiados→tienda→fiado→monto/«Abonar todo el saldo» | `pages/Fiados/Fiados.tsx` |
| Devolver / arrepentimiento | Informes→Devoluciones (motivos incl. «Se arrepintió») — **es un aviso**, el stock vuelve cuando el PC valida | `ReturnsSection.tsx`, `utils/returnReports.ts` |
| Corregir una venta | Historial→venta→«Editar venta» (bloqueado si el PC no declara `saleEdits` o ≥5 revisiones) | `SalesHistory.tsx` 669-686, `SaleEditor.tsx`, `utils/saleEdit.ts` |
| Anular/devolver venta | **No existe para el vendedor** (`!workerView` oculta «Anular / devolver») | `SalesHistory.tsx` ~772 |
| Agenda del día | Informes→Agenda (Atrasado, Hoy, Mañana; toca una visita → abre `/sales?store=`) | `AgendaSection.tsx` |
| Ver stock | Inventario (una fila por producto, estado Agotado/Bajo/OK, filtros por tarjeta) | `MobileInventoryList.tsx`, `Inventory.tsx` |
| Saber si se envió | Pestaña «Hoy»: punto de color + resumen; alertas rojas globales solo si hay problema | `SyncDot.tsx`, `SyncAlerts.tsx`, `SyncSummaryCard.tsx`, `utils/syncStatus.ts` |
| Entregas (entregador) | Inicio→«Mis entregas de hoy» = Agenda con botones Entregado / No entregado | `DeliveryActions.tsx`, `AgendaSection.tsx` |

**Lo que NO existe [V, grep]:** concepto de «camión/carga» (solo hay un ícono `truck` en capacitación: `training/icons.tsx`), «repetir último pedido», recomendación por tienda, orden/siguiente en el selector, cierre/resumen del día imprimible para el vendedor, modo de ahorro de batería, ajuste de tamaño de letra, cobro por método (solo «Pagado»/«Fiado», método `cash` «no declarado» — `docs/CONTRATO-VENTAS-DEVOLUCIONES-EDICION.md` §2), vuelto/efectivo recibido (`cashNet=0` en celular, `Sales.tsx` 223-226).

---

## 2. Modelo de esfuerzo (SUPUESTO) y cómo se calculó

Constantes del generador (`generar_simulacion.py`): 1 toque = **1,6 s** (pantalla pequeña, sol, una mano, incluye leer); 1 tecla = **0,55 s**; 1 gesto de desplazamiento = **1,8 s**; esperas de guardado 0,6–1,2 s. Los **pasos** salen del flujo real leído [V]; los **segundos** son supuestos.

Resultado del modelo sobre los 1.625 visitas simuladas (5 trabajadores × 7 días; jornada normal ≈ 49,5 visitas):

| Acción (flujo de hoy) | Toques (media) | Segundos (media) | Notas |
|---|---|---|---|
| **Llegar y escoger tienda** | ~3 toques + 0–4 letras (o 1 toque + 1–3 deslices) | ~6–9 s | Buscador o lista; sin orden de ruta. |
| **Armar un pedido de ~4 productos** | ~8–10 toques + deslices | ~20 s | Catálogo plano; cada unidad = 1 toque hasta 4; >4 = abrir carrito y teclear. |
| **Cobrar contado** (total de la venta) | **14,9 toques** | **35,7 s** | Incluye elegir productos, «Ver carrito», «Cobrar». |
| **Fiar todo** | **15,3** | **36,3 s** | +1 toque («Fiado») frente a contado. |
| **Mixta** (pagó una parte) | **17,2** | **42,2 s** | +4–6 teclas (monto) y a veces fecha de vencimiento. |
| **«Ya salí»** | 1 | ~2 s | Solo si se acuerda (10 % lo olvidó en la simulación). |
| **Cobrar un abono** | **5,6** | **16,4 s** | Sin buscador; 1 formulario por fiado (en 38 de 183 abonos la tienda tenía ≥2 fiados abiertos → repetir). |
| **Editar una venta** | **9,4** | **20,2 s** | Historial→venta→Editar→cantidad→motivo→Guardar. |
| **Devolución / arrepentimiento (informe)** | **17,0** | **37,5 s** | Tienda y venta por listas desplegables. |
| **Visita sin venta + dejar el motivo bien** | ~15 toques | ~35 s | Sin ese formulario el motivo se pierde (ver §3.5). |

**Un día típico de 50 negocios** (media de días normales, 5 trabajadores, domingo y feria aparte): **≈ 878 toques, ≈ 36,6 min** (máx. 43,8); por visita **≈ 16,3 toques y ≈ 41 s**. Con ×1,5–2 por realidad (duda, lectura al sol, equivocarse, saludar al cliente con el celular en la mano) → **55–75 min**. **×50 negocios:** cada toque ahorrado por visita = ~50 toques ≈ 1,3–2 min/día/vendedor; cada 10 s ahorrados por venta = ~8 min/día.

---

## 3. Recorrido paso a paso de UN DÍA TÍPICO del vendedor (Laura, V001, martes 22-dic)

Datos: `trabajador\V001\dia-2-2026-12-22.json` (48 visitas, 38 ventas, 5 abonos, 2 ediciones, 1 devolución).

### 3.1 Salir con la carga (07:30–07:45)
1. Abre la app → cae en **Inicio** (héroe «Hola, Laura / Vendido hoy $0») [V `WorkerMobilePortal.tsx` 416-426]. **Toque 1.**
2. Quiere saber **«¿qué llevo en el camión?»**. Va a **Inventario** (1 toque). Ve una fila por producto con *Agotado/Bajo/OK* y unidades [V `MobileInventoryList.tsx`].
   * **Duda:** ese número es **el stock global del PC** (`snapshot_products`, el mismo para los 5 trabajadores; «el PC publica un solo inventario» — `GUIA-PRUEBAS-MANUALES` A9), **no su carga**. No hay lista «lo que cargué hoy» ni «lo que me queda». [V ausencia; S sobre el modelo mental: el vendedor cree que ve su camión.]
   * Cuando otro compañero vende, **este número solo cambia tras el viaje de ida y vuelta** (PC publica ~4 s tras el cambio; el celular sincroniza cada 60 s — `syncStatus.ts` comentarios). Entre medias puede ver 10 cuando ya no hay.
3. Mira **Hoy** (1 toque) para verificar que sincroniza: punto de color + «Sincronizado · hace 1 min» [V `SyncDot.tsx`]. **Duda resuelta aquí, pero solo aquí.**
4. Agenda: Informes→Agenda (2 toques): ve «Hoy · Faltan 48 de 48» con las visitas **en el orden que dejó el PC** (`position`), **pero ese orden no se usa en el selector de Vender** [V: `StorePicker` recibe `assignedStores`, no la agenda].

**Costo:** ~5 toques, ~10 s. **Falta:** «Mi carga de hoy» (lo cargado, lo que queda, lo vendido) y un aviso de qué productos cambiaron desde ayer.

### 3.2 Llegar a un negocio
1. Pestaña **Vender** (1 toque; si ya vendió, la pantalla ya está en «¿A qué lugar vas a hacer la venta?» tras la venta anterior [V `Sales.tsx` 704-705]).
2. Lista de 60 tiendas con las **atendidas hoy al final** [V `pickStores`]. El orden de arriba es el de asignación, **no la geografía ni la agenda**. Busca por 3–4 letras o desliza 1–3 veces → **~3 toques, ~6–9 s**.
   * **Duda:** nombres repetidos («Tienda La Esquina» ×2) distinguibles solo por una línea gris de dirección (V001 día 1, caso incómodo en el JSON).
   * **Duda:** no se ve cuánto debe esa tienda, ni qué compró la última vez, ni si hoy le toca.
3. Al tocar la tienda queda «arrive» con hora [V `visitLog.ts`] y se abre el catálogo. Aparece la nota de la tienda (`store-note`) si existe [V].

### 3.3 Cobrar (contado), fiar, cobrar un abono
**Contado (62–77 % de las ventas en la simulación):**
* Catálogo plano de productos con avatar de letra, «N disponibles» y precio; cada toque suma 1 [V `Sales.tsx` 874-902]. Sin categorías ni «los más vendidos a esta tienda». Para **12 unidades** de un producto: tocar «+» 11 veces **o** abrir carrito (1), tocar el campo (1), teclear (2) [V: campo `type="number"` sin `inputMode`, `Sales.tsx` 1030-1038].
* «Ver carrito · 4 / $ 96.500» (1 toque) → pestaña **Pago** → «Pagado» ya viene marcado → botón grande **«Cobrar $96.500»** (1 toque) [V]. Sonido + vibración + notificación «Venta registrada: $96.500 en La Esquina» [V `notify`, `playFeedback`].
* Total del pedido: **~15 toques, ~36 s**.
* **Dónde duda:** (a) **no hay «vuelto»** (no pregunta cuánto le dieron): el vendedor calcula de cabeza; (b) **«Pagado» no pregunta el método** (decisión de producto del contrato; está bien para el PC, pero el vendedor igual recibe transferencias y las mezcla en «efectivo no declarado» [V contrato §2]); (c) tras cobrar, **la pantalla vuelve a «¿A qué lugar…?» y solo muestra «Venta #N registrada en X»**; no muestra el total ni «enviada».

**Fiar (todo):** «Fiado» (+1 toque) → «Fiar $96.500» (1) → **~15 toques**. **Mixta:** «Fiado», tocar «¿Cuánto pagó ahora?», teclear (`type="number" inputMode="decimal"` ✔), a veces elegir vencimiento (+7/+15/+30) → **~17 toques, ~42 s**. El resumen «Pagó ahora / Queda fiado» es claro [V]. Si el PC no declara `fiados` el botón desaparece con un aviso (`NO_FIADO_NOTICE`) [V].

**Cobrar un abono de un fiado anterior:** no está en la venta. Camino real: **Inicio (1) → Fiados (1) → deslizar buscando la tienda (sin buscador, 1–4 deslices) → tocar el fiado (1) → «Abonar todo el saldo» (1) o teclear monto (1 + 4–6 teclas) → «Registrar abono» (1)** = **~5,6 toques, ~16 s**, y **de nuevo por cada fiado abierto de esa tienda** [V `Fiados.tsx`: formulario por fiado; no hay «abonar a la tienda» que reparta al fiado más viejo].
* **Dónde duda:** (a) al llegar a la tienda **nadie le dice «esta tienda te debe $240.000, vencido hace 9 días»**; tiene que acordarse e ir a Fiados; (b) el cobro de un abono **no cuenta como «atendida»** en el selector (solo ventas e informes) [V `StorePicker` mira ventas e informes]; (c) la fecha del abono viene en un `<input type="date">` que se ve aunque casi siempre es hoy.

### 3.4 Devolver, arrepentirse, corregir una venta
* **Devolver / «Se arrepintió»:** Informes (1) → Devoluciones (1) → Nuevo (1) → Tienda en lista desplegable (2–3; 50 opciones) → Venta en lista (2) → Motivo (2) → producto/cantidad (2–3) → nota (opcional, obligatoria con «Otro») → Guardar = **~17 toques, ~38 s** [V `ReturnsSection.tsx`].
  * **No cambia inventario ni plata en el acto**: «Solo es un aviso» hasta que el PC valide (aceptada/ajustada/rechazada) [V `returnReports.ts` línea 253; contrato]. El vendedor **ve el mismo stock** aunque ya recibió la mercancía de vuelta. [S: puede revender sin querer lo que ya devolvió]
  * Un arrepentimiento **de toda la venta** (dos minutos después de cobrar) pasa por el mismo formulario largo, no por un «Deshacer esta venta» [V: no existe; la anulación está oculta para el vendedor].
* **Corregir una venta:** Historial (1) → hoy ya viene filtrado (1 toque de lista/deslices) → tocar venta (1) → «Editar venta» (1) → «−/+» o teclear (2–3) → motivo en lista (2: «Me equivoqué / Acordé otro descuento / Cambió lo pagado o fiado / Otro») → «Guardar» (1) (+ confirmación si avisa) = **~9 toques, ~20 s** [V `SaleEditor.tsx`, `saleEdit.ts`].
  * **Dónde duda:** si la venta **ya se envió** y el PC no declara `saleEdits`, el botón **ni aparece** y solo se lee un texto gris (`edit-blocked`) [V `SalesHistory.tsx` 685-687]. Si el PC la tiene «en revisión» el vendedor lo lee en el detalle, **no hay aviso** cuando decide [V `editStatusLabel`; S sobre la notificación].
  * Máx. 5 revisiones por venta y 100 ediciones/jornada [V `saleEdit.ts`]: razonable.

### 3.5 Cerrar el negocio y pasar al siguiente
* **«Ya salí»** (1 toque) en el banner «Estás en X desde las 08:12» que aparece al volver al selector [V `StorePicker.tsx` 84-89]. Si **se olvida**, la visita queda abierta («una anterior sin salida marcada se queda así, porque no se sabe cuándo se fue» — `visitLog.ts` 41-45); en la simulación **10 % de visitas** (158 de 1.625).
* **Visita sin venta:** «Ya salí» la guarda como *sin venta, motivo «otro»* [V `StorePicker.tsx` 61-63] — **el motivo real (cerrado, precio, dueño ausente, tiene inventario) se pierde** salvo que vaya a Informes→Visita (select de **toda la ruta**, fecha, resultado, motivo: ~15 toques). En la simulación 81 de 245 visitas sin venta quedaron sin motivo y 71 lo hicieron por el formulario largo.
* **Siguiente negocio:** no hay «siguiente». Vuelve a buscar en la lista de 60 (esta vez con la anterior ya al fondo). Con Maps: «Hacer ruta · 1/N» abre etapas de 5 paradas en Google Maps [V `WorkerMobilePortal.tsx` 510-556] pero **no se conecta con el estado de la lista** (tras terminar la etapa 1 no «avanza» a la 2 ni marca visitadas).

### 3.6 Fin del día
* **No hay «Cerrar el día» ni resumen para el vendedor.** Todo se envía solo (2 min tras la última actividad, tope 5 min [V `sendSchedule.ts`]). «Vendido hoy» y «Avance de hoy: X de 60 tiendas atendidas» sí existen (Informes→Hoy), pero **no el desglose del dinero**: cuánto efectivo debe tener en la mano (contado + abonos), cuánto fió, cuántos abonos, devoluciones por validar, ediciones por revisar. Tiene que calcular en su cabeza o sumar con la pestaña Semana [V `TodaySection.tsx`, `SummarySection.tsx`]. En la simulación V001 martes: vendió ≈ $4,2 M, fiado ≈ $0,75 M, abonos 5, devoluciones 1, ediciones 2.
* Estado del envío: debe ir a **Hoy** para ver «Sincronizado · hace 3 min» y si hay «N por enviar» [V].

---

## 4. ¿Se guardó? ¿Se envió? (la confianza del vendedor)

| Evento | Qué ve hoy [V] | Qué le falta |
|---|---|---|
| Cobrar | Sonido/vibración + notificación local «Venta registrada: $X en T» + banner verde «Venta #N registrada» en el selector | Total y «guardada en el celular» explícito; el # no le dice nada. |
| Envío al PC | Solo en **Hoy** (`SyncDot`): «Sincronizado · hace N min», «N por enviar»; alertas rojas globales (`SyncAlerts`) únicamente cuando hay problema (sin vincular, 30 min en silencio, sin internet con pendientes) | **No hay marca por venta** («Enviada ✓» / «Pendiente») en el Historial; solo los **abonos** muestran «Enviado/Pendiente de envío» [V `Fiados.tsx` 79]. |
| PC rechazó una jornada | `rejections` → «Rechazada por el PC: una jornada» en `syncStatus` | No dice **cuál venta** ni qué hacer; nadie la corrige desde el celular. |
| Edición/devolución enviada | Texto de estado en el detalle (`editStatusLabel`); Devoluciones muestra Pendiente/Validada/Rechazada/Ajustada [V `returnReports.ts`] | Sin aviso cuando cambia el estado. |
| Inventario | «Sincronizado · inventario del 22/12» si pasan 2 días [V `syncStatus.ts`] | No dice **qué productos cambiaron**. |

**Lo que el vendedor no sabe:** si «Sincronizado» significa «mis 40 ventas de hoy ya están en el PC» (no: son dos cosas — `lastSyncOkAt` vs `unsent` — y la barra de arriba del layout no la muestra) [V]. Propuesta QOE-04.

---

## 5. Sin internet (día 4, Camila V003: 39 ventas, todo guardado, nada sube) [V + S]

* **Verificado:** vender, fiar, abonar, devolver y editar funcionan sin red; todo es SQLite local; la cola de envío reintenta sola; las ventas **no se bloquean** por no estar vinculado (`syncAlerts.ts` comentario). `SyncAlerts` muestra «N ventas guardadas»; `SyncDot`: «Sin internet · última vez: ayer 19:12 · N por enviar» (solo en Hoy).
* **No se actualiza el stock** global mientras no hay red: la oferta del catálogo puede mostrar algo que otro ya vendió → «Vender así» (sobreventa permitida con pregunta, **57 ventas** en la simulación, mayormente los 2 productos escasos de los días 3 y 5) [V `Sales.tsx` 678-685].
* **Al volver la red:** se sube todo junto (lotes de ≤150 ventas por jornada, el último lleva visitas/devoluciones/ediciones/abonos [V `mobileWorkday.ts` 187-306]). El vendedor **no ve lotes**: solo «N por enviar» que baja. Si el PC rechaza un lote, ve «Rechazada por el PC: una jornada» sin detalle.
* **Duda legítima [S]:** «¿puedo cerrar la app? ¿se pierde si me quedo sin batería?». La app dice «Tus ventas… le llegan al administrador solas… o al salir de la app» pero no hay texto que diga «están guardadas aunque se apague el celular».
* **Falta:** indicador permanente (en el encabezado) con «Todo enviado ✓ / 12 por enviar / sin internet» y un botón «Enviar ya» de 1 toque en cualquier pantalla (hoy solo la alerta roja ofrece «Enviar ahora» y la pestaña Hoy).

## 6. Inventario cambia a mitad de día (día 3, 11:05) [V + S]
* El catálogo se recarga con `PRODUCTS_CHANGED`; si el **precio** de una línea del carrito cambió, avisa «Cambió el precio de un producto del carrito. Revisa el total antes de cobrar.» [V `Sales.tsx` 158-168, 511-527]. El **stock** de la línea se actualiza **en silencio** (la línea solo se pinta con advertencia si `cantidad > stock`).
* **No hay aviso** «llegó mercancía: subieron 9 productos» ni «se agotó X». Un vendedor que ya había decidido «no tengo Arequipe» no se entera de que sí hay.

## 7. Cambio de ruta (Jorge, V004, día 5) [V + S]
* **Verificado:** las tiendas asignadas salen de `getAssignedStores(stores, assignments, workerId)`; el selector y «Mis tiendas» solo muestran las asignadas; los fiados se agrupan por `storeId` y el nombre sale de `listStores` (**todas las guardadas, no solo las asignadas** [V `mobileApp.service.ts` 336-344]) → los fiados de la ruta vieja **siguen apareciendo con su nombre** y son cobrables.
* **No se sabe [S]:** si la agenda nueva llega antes de que el vendedor abra la primera venta; en la simulación llega a las 10:20 y la simulación deja 33 tiendas de la ruta vieja con fiado abierto. **Falta** un aviso «Tu ruta cambió: 60 tiendas nuevas; tienes fiado abierto en N tiendas de la ruta anterior» y una vista «Cartera de mi ruta anterior».

## 8. Feria / día de lotes (Marta, V005, sábado 26) [V + S]
* 130 ventas pequeñas en **una sola tienda** de feria + 49 visitas normales = 170 ventas → **2 lotes (150 + 20)**; el modelo estima **82 min de pantalla** (≈ 40 toques por visita normal). Cada venta de feria vuelve a «¿A qué lugar vas a hacer la venta?»: **2–3 toques extra por venta solo para reseleccionar la misma tienda** [V `Sales.tsx` 704-705 resetea `selectedStoreId`].
* **Falta:** «Seguir vendiendo en esta tienda» (mantener la tienda tras vender) o modo «venta rápida de mostrador» con totales corridos.

---

## 9. El ENTREGADOR (Iván, E001): recorrido de un día (lunes 21-dic: 31 pedidos)

Datos: `trabajador\E001\dia-1-2026-12-21.json`. Rol detectado por `useAgendaRole`: si el PC lo vinculó a un trabajador, el Inicio muestra «Mis entregas de hoy» en vez de «+ Nueva venta» y oculta «Registrar visita» [V `WorkerMobilePortal.tsx` 422-454].

1. **Salir con la carga:** Inicio→«Mis entregas de hoy» (1 toque) = Agenda del día con las entregas «Hoy · Faltan 31 de 31». Cada fila: **tienda**, «Pedido <saleRef>», dirección, «A cobrar $X» [V `AgendaSection.tsx` 46-65, `AmountDue`].
   * **No ve QUÉ lleva el pedido** [V: esquema de `delivery` = `saleId, saleRef, amountDue, storeId, storeName`, sin renglones — `AGENDA-TRABAJADORES.md`]. No puede armar el camión ni verificar la carga contra el pedido. **Mayor brecha del rol.**
   * **No hay «carga total del camión»** (suma de unidades por producto de los 31 pedidos) ni «a cobrar hoy: $4,6 M».
2. **Orden:** las entregas llegan «primero entregas, luego plantilla» con `position` (n.º dentro del día) [V]; **no se optimiza la ruta** (no usa `buildGoogleMapsRouteSegments` para entregas; sí lo usa «Mis tiendas» de vendedores). Sin teléfono ni «Abrir en Maps» por fila [V ausencia].
3. **Entregar:** «Entregado» (1) → monto cobrado opcional (campo `inputMode="decimal"`, atajo «Cobré el total ($X)» ✔) (1–2) → Guardar (1) ≈ **3,8 toques, ~9 s** [V `DeliveryActions.tsx`]. Con cobro parcial: +5 teclas. **«No entregado»** (1) → motivo en lista (1–2) → nota (obligatoria con «Otro») → Guardar ≈ **4–5 toques**.
4. **Dónde duda:** (a) **entrega parcial** («faltó 1 caja»): solo hay entregado / no entregado; la diferencia se escribe en la nota y **no cambia inventario ni deuda** (es solo un registro — `AGENDA-TRABAJADORES.md` «NO cambia importes de ventas ni stock»); (b) **dos pedidos del mismo negocio** salen como dos filas; (c) **«Marcar de nuevo»** tras rechazo del PC aparece sin explicar por qué (`rejectedDeliveryText` existe pero depende del estado guardado [V]); (d) entregas de mañana visibles pero **bloqueadas** («Se podrá marcar ese día») — correcto, pero sin botón para ver detalle.
5. **Stock/camión:** igual que el vendedor: ve el stock global del PC en Inventario; **no ve lo que tiene cargado** ni descuenta lo entregado (las entregas «solo se registran»).
6. **Sin internet:** igual que el vendedor; los resultados se guardan y suben después; el PC puede **rechazar** alguno y el entregador solo lo sabría al reabrir la agenda.
7. **Modelo ×31 pedidos:** **~3,8 toques y ~9 s por entrega**, ≈ **4,7 min de pantalla pura**; lo caro es lo que **no** puede hacer (verificar contenido, cobrar con método, firmar, tomar foto).
8. **Resumen de fin de día del entregador:** no existe (entregados X / no entregados Y / cobrado $Z / por qué fallaron). En la simulación: 24 entregados, 7 no entregados, $2,78 M cobrados de $4,65 M por cobrar (el día 1).

---

## 10. Tabla de features: sirven / faltan / fricciones triviales

### 10.1 Ya sirven (verificado)
| Feature | Archivo | Por qué sirve |
|---|---|---|
| Venta 100 % offline con idempotencia | `Sales.tsx` (`idempotency_key`, `attemptRef`), `mobileDb.ts` | No pierde ni duplica ventas con doble toque. |
| Botón de cobro que dice la plata | `Sales.tsx` 1321-1327 | «Cobrar $X», «Fiar $X», «Cobrar $X y fiar $Y» evita errores. |
| Catálogo sin buscar + «N disponibles» + «Agotado» | `Sales.tsx` 874-902 | 0 toques de búsqueda para lo común. |
| Búsqueda sin tildes y por varias palabras | `utils/storePicker.ts` | «jose» encuentra «José». |
| Tiendas atendidas hoy al final | `StorePicker.tsx` | Menos duplicados. |
| «Ya salí» con hora y resultado automático | `StorePicker.tsx`, `visitLog.ts` | Mide tiempo por tienda sin formulario. |
| Alertas persistentes de vinculación y envío | `SyncAlerts.tsx`, `syncAlerts.ts` | No bloquea, pero avisa. |
| Fiados por tienda, vencidos, «Abonar todo» | `Fiados.tsx` | Claro, con total por cobrar. |
| Envío agrupado y lotes de 150 | `sendSchedule.ts`, `mobileWorkday.ts` | Escala a días grandes. |
| Aviso de cambio de precio en el carrito | `Sales.tsx` 158-168 | Evita cobrar un precio viejo. |
| Sobreventa permitida con pregunta («Vender así») | `Sales.tsx` 678-685 | No frena la venta por un stock desfasado. |
| Capacidades del PC (`fiados`, `saleEdits`…) | `useCapabilities`, `pcCapabilities.ts` | Evita rechazos por PC viejo. |
| Agenda con Atrasado/Hoy/Mañana y «tocar para vender» | `AgendaSection.tsx` | Une plan y venta. |
| Entregas con atajo «Cobré el total» | `DeliveryActions.tsx` | 4 toques por entrega. |
| Inventario simple para el vendedor | `MobileInventoryList.tsx` | Sin SKU ni mínimos. |

### 10.2 Faltan para operar a 50 negocios/día
| # | Falta | Impacto | Esfuerzo |
|---|---|---|---|
| 1 | **«Repetir último pedido de este negocio»** (y «lo que más compra») | Alto: −8 a −10 toques por venta | M |
| 2 | **Deuda visible al llegar** (chip «Debe $240.000 · vencido 9 d» en la lista y en la cabecera de la venta) y **«Cobrar abono» directo desde la tienda** | Alto: dinero | M |
| 3 | **Abonar a la tienda** (reparte al fiado más viejo) en vez de un formulario por fiado | Alto | S–M |
| 4 | **Orden de ruta/agenda + «Siguiente negocio»** (usa `position` del `agenda.json`) | Alto | M |
| 5 | **Resumen y cierre del día** (efectivo esperado, fiado, abonos, pendientes de envío/validación) | Alto: dinero y confianza | M |
| 6 | **Marca «enviada» por venta** y contador siempre visible en el encabezado | Alto | M |
| 7 | **«Seguir en esta tienda»** tras vender | Medio (ferias/ventas múltiples) | S |
| 8 | **Motivo de «sin venta»** en 1–2 toques desde «Ya salí» (chips: cerrado, tiene stock, precio, dueño ausente) | Medio: datos para el administrador | S |
| 9 | **Deshacer venta reciente** (≤ 5 min, antes de enviar) | Medio: errores | M |
| 10 | **Nuevos productos/cambios de stock**: aviso «Llegó mercancía: 9 productos» | Medio | S |
| 11 | **Entregador:** renglones del pedido, carga total del camión, teléfono/Maps por entrega, orden de ruta, entrega parcial | Alto para el rol | L (PC + contrato) |
| 12 | **«Mi carga» por trabajador** (stock asignado vs stock global) | Alto si se quiere control por vendedor | L (depende del inventario por producto) |
| 13 | **Ajuste de tamaño de letra / modo sol (alto contraste)** y **modo ahorro de batería** | Medio | S–M |
| 14 | **Búsqueda en Fiados y en el selector de tienda de Devoluciones/Visita** | Medio | S |

### 10.3 Fricciones triviales (texto, datos sin valor, listas, atajos)
| # | Dónde | Qué pasa [V] | Arreglo |
|---|---|---|---|
| T1 | `Sales.tsx` 748 | «Atajos: F2 escáner · F9 confirmar · Esc…» existe en el DOM (en CSS móvil se oculta, `Sales.css` 681; **verificar en Android**) | Dejarlo solo en PC. |
| T2 | `Sales.tsx` 746 | Subtítulo «Busca los productos y prepara el pedido de tu tienda» y eyebrow «VENTA EN RUTA» ocupan altura | Quitar en celular. |
| T3 | `Sales.tsx` 1030-1038 | Cantidad = `type="number"` `min=1`, `parseInt`: sin `inputMode`, no admite decimales, borrar el campo lo deja en 1 | `inputMode="decimal"` + pad numérico (ver QOE-05). |
| T4 | `Fiados.tsx` 40 | `inputMode="numeric"` en abono: no sirve cuando se acepten decimales de moneda; ok hoy (COP) | Mantener, validar con `currency_decimals`. |
| T5 | `Fiados.tsx` 44-47 | Fecha del abono y nota siempre visibles | Colapsar en «Más opciones». |
| T6 | `StorePicker.tsx` 13 | El buscador solo aparece **desde 6 tiendas** (bien) pero no recuerda la última búsqueda ni el municipio | Recordar chip de municipio del día. |
| T7 | `StorePicker.tsx` 121 | Solo «Atendida»; no distingue «con venta / cerrada / reagendada / abono» | Mostrar el resultado. |
| T8 | `ReturnsSection.tsx` 364 | La tienda se escoge en un `<select>` de ~60 opciones | Selector con búsqueda (`StorePicker` reutilizable). |
| T9 | `WorkerMobilePortal.tsx` 750 | «Fecha de visita» con calendario en cada informe | Predeterminar hoy y ocultar. |
| T10 | `WorkerMobilePortal.tsx` 816-820 | En «Hoy» se ve el aviso de ubicación y un párrafo largo sobre envío | Una línea; el resto en «Más». |
| T11 | `WorkerMobilePortal.tsx` 463-475 | Inicio tiene Capacitación, «Mis tiendas», etc. a la misma altura que «Fiados» | Priorizar por frecuencia: Vender, Fiados, Hoy. |
| T12 | `Fiados.tsx` 124 | `storeName` cae a «Tienda» si el id no existe | Mostrar «Tienda eliminada» + id corto. |
| T13 | `MobilePolish.css` 23-88 | Tamaños fijos en **px** (12–13 px en varios textos secundarios); el preámbulo exige **rem** | Migrar a rem; mínimo 14 px para datos que se leen al sol. |
| T14 | `SalesHistory.tsx` 547-570 | Tabla con columnas «#», «Fecha», «Tienda»: el # no le sirve al vendedor | Mostrar tienda grande y hora; # pequeño. |
| T15 | `SalesHistory.tsx` | Sin búsqueda por tienda en el filtro del celular (`placeholder="#12 o T-000012"`) | Buscar por nombre de tienda. |
| T16 | `Sales.tsx` 1136 | El aviso «no-fiado-notice» aparece en el carrito cuando el PC viejo no declara `fiados` | Mover al selector de cobro, no en medio. |

---

## 11. Venta fraccionada e inventario por producto: qué rompe/exige en el celular (U-05)

Diseño: `DISENO-VENTA-FRACCIONADA-2026-12-23.md` (cantidades en milésimas, 3 decimales, casilla «Caja», `parseQty` acepta coma o punto, glifos ½ ¼ ⅛ solo en pantalla). Para el vendedor:

1. **Entrada de cantidad:** hoy `Sales.tsx` 1030-1038 usa `parseInt` y `Math.max(1, quantity)` (línea 307) → **falla en silencio** al escribir «0,5» (lo convertiría en 1 → cobra el doble). Necesita `inputMode="decimal"`, `parseQty`, error visible («Este producto se vende por unidades enteras») y que **el botón «−» no baje de 0,125/0,5 según paso**. [V para la limitación actual; S para el diseño final.]
2. **Atajos:** en variantes «Caja», chips **½ · ¼ · ⅛ · 1** junto al «+» (1 toque en lugar de teclear); el campo conserva teclado numérico con coma. Sin esto, 0,5 cuesta ~4 toques/teclas.
3. **El «+1» del catálogo** hoy suma 1 unidad por toque (`addToCart`); en una «Caja» debe sumar la unidad natural (1 caja) y mostrar «0,5 caja = $X». El subtotal de la línea debe seguir el redondeo del PC (`currency_decimals`) para que **el PC acepte la venta** (igualdad exacta del subtotal; diseño §3).
4. **Stock en pantalla:** hoy `${variant.stock} disponibles` (entero). Con fracciones: «2,5 cajas» (o «2½»), `Agotado` cuando `stock_milli ≤ 0`; el aviso de sobreventa (`oversellQuestion`) debe hablar en la misma unidad.
5. **Edición y devolución:** `SaleEditor.tsx` (input `type="number" min=1 inputMode="numeric"`, línea 143) y `ReturnsSection.tsx` (línea 441, `step=1`, `Math.max(1,…)`, tope `capOf`) también son enteros → necesitan el mismo control. Una devolución de «0,25 caja» debe caber en el tope por venta.
6. **Inventario por producto (§13/I-01):** la fila `MobileInventoryList` ya une variantes en una fila de producto; con fracciones debe mostrar «2,5 cajas = 30 unidades» (`describeStock` ya tiene un renglón de «cajas», `text.boxes` [V línea 71]). Para el entregador, mostrar las cantidades de cada pedido en la misma unidad.
7. **Riesgo de dinero (alto):** cualquier punto de entrada que siga usando `parseInt` **cobra de más sin error** (0,5 → 1). Pruebas: cada campo de cantidad (Sales, SaleEditor, ReturnsSection, Stocktake `Stocktake.tsx`, StockMoveForm) con «0,5 / 0.5 / ,5 / 0,125 / 0,0001».

---

## 12. Priorización (impacto = dinero + tiempo del vendedor + errores evitados; esfuerzo S ≤ 1 día · M 2–4 días · L > 1 semana)

Propuestas convertibles en backlog; los toques/minutos son del **modelo** (§2).

| ID | Propuesta | Archivos (candidatos) | Impacto (estimado ×50 negocios) | Esf. |
|---|---|---|---|---|
| **QOE-01** | **«Repetir último pedido» de la tienda** (botón en la cabecera de la venta con «Pedido del 18/12: 6 productos, $96.500») + chips «lo que más compra» | `Sales.tsx`, `mobileDb.ts` (consulta `listSales` por `store_id`), `utils/cart.ts` | −8 toques y −20 s por venta recurrente; con 60 % de recompras ≈ −8 min/día/vendedor | M |
| **QOE-02** | **Deuda visible + abono desde el negocio**: chip «Debe $X · vencido N d» en `StorePicker` y botón «Cobrar abono» que abre `PaymentForm` en un panel; «Abonar a la tienda» reparte al fiado más viejo | `StorePicker.tsx`, `Fiados.tsx` (`PaymentForm`), `utils/credits.ts` | Dinero: recordar cartera vieja; −3 toques por abono; evita formularios repetidos (38/183 con ≥2 fiados) | M |
| **QOE-03** | **Orden de ruta + «Siguiente negocio»**: ordenar el selector con `position` de la agenda y destacar «Sigue: X»; marcar con ✓ lo hecho | `StorePicker.tsx`, `utils/agenda.ts` | −2 a −4 s por visita ≈ −3 min/día; menos olvidos de tiendas | M |
| **QOE-04** | **Cierre/Resumen del día + marca «enviada» por venta + indicador permanente**: tarjeta «Hoy» (efectivo esperado, fiado, abonos, por enviar, por validar), ✓/⏳ en Historial, punto de sync en el encabezado | `WorkerDayPanel.tsx`, `TodaySection.tsx`, `SalesHistory.tsx`, `MobileLayout.tsx`, `SyncDot.tsx` | Confianza + cuadre de caja; menos llamadas «¿llegó?» | M |
| **QOE-05** | **Teclado y cantidad**: `inputMode="decimal"`, pad grande para cantidades y montos, «−/+» con paso, quitar el cero forzado; atajos ½ ¼ ⅛ (para U-05) | `Sales.tsx`, `SaleEditor.tsx`, `ReturnsSection.tsx`, `Fiados.tsx` | Evita errores (0,5→1); −4 toques por línea con cantidad >4 | S (hoy) + M (U-05) |
| **QOE-06** | **Motivo de «sin venta» en 2 toques**: tras «Ya salí» sin venta, chips «Cerrado / Tiene stock / Precio / Dueño ausente / Otro» | `StorePicker.tsx`, `visitLog.ts`, `WorkerMobilePortal.tsx` | −13 toques por visita sin venta (~245/semana); datos útiles | S |
| **QOE-07** | **«Seguir en esta tienda»** y venta rápida (mantiene la tienda tras cobrar) | `Sales.tsx` 704-705 | Día de feria: −2 a −3 toques por venta (≈ −12 min en 130 ventas) | S |
| **QOE-08** | **Deshacer venta (≤ 5 min / sin enviar)** y arrepentimiento en 3 toques con stock inmediato local | `SalesHistory.tsx`, `mobileDb.ts`, contrato `regret` | Errores evitados; −14 toques por arrepentimiento (34/semana) | M |
| **QOE-09** | **Aviso de cambios de inventario** («Llegó mercancía: 9 productos»; «se agotó X») + lista de cambios | `Sales.tsx`, `driveSync.service.ts`, `PRODUCTS_CHANGED` | Ventas no perdidas / sobreventas evitadas (57/semana) | S–M |
| **QOE-10** | **Entregador:** renglones del pedido + carga total del camión + resumen de cobro; entrega parcial; Maps/teléfono por fila; orden de ruta | `AGENDA-TRABAJADORES.md` (contrato `delivery.items`), `AgendaSection.tsx`, `DeliveryActions.tsx`, PC `modules/agenda` | Cierra la mayor brecha del rol; evita viajes sin producto | L |
| **QOE-11** | **«Mi carga» por trabajador** (stock asignado, vendido, restante) y alerta cuando otro compañero agota un producto | inventario por producto (§13), snapshot por trabajador | Dinero (control de faltantes por vendedor) | L |
| **QOE-12** | **Accesibilidad al sol:** modo alto contraste, tamaño de letra (rem), mínimo 14 px, botones ≥ 48 px, modo ahorro de batería (oscuro/menos animación) | `MobilePolish.css`, `Settings` | Menos errores de lectura; batería | M |
| **QOE-13** | **Buscadores faltantes** (Fiados por tienda, selector de tienda en Devoluciones/Visita, Historial por tienda) | `Fiados.tsx`, `ReturnsSection.tsx`, `SalesHistory.tsx` | −3 deslices por consulta | S |
| **QOE-14** | **Textos y fricciones triviales** T1–T16 (§10.3) | varios | Pequeño pero acumulable | S |

**Orden recomendado:** QOE-05 (primero, bloquea la venta fraccionada y evita cobrar de más) → QOE-02 → QOE-01 → QOE-04 → QOE-03 → QOE-06/07 → QOE-09 → QOE-10 (entregador, contrato nuevo) → resto.

---

## 13. Qué NO se verificó
* Ninguna pantalla real, Android, sol, batería, vibración ni sonido; ni el comportamiento de `<input type=number>` en el teclado de un Android concreto. Ocultamiento de «Atajos» en CSS (T1) está en `Sales.css` 681 pero no se vio en pantalla.
* Los **tiempos** son del modelo del §2; los porcentajes de mezcla (contado 77 %, fiado 11 %, mixta 12 %), visitas sin venta (15 %) y olvidos de «Ya salí» (10 %) son **supuestos de la simulación**, no datos reales.
* Cómo decide el PC la agenda del entregador y si un trabajador vinculado ve «Mis tiendas» (solo se leyó el contrato).
* Si `listStores` devuelve todas las tiendas o las del trabajador en el caso de reinstalación (se leyó el servicio; no la consulta SQL de `mobileDb.ts`).
* La semántica exacta del stock del celular tras ventas de **otros** trabajadores (se infiere de `GUIA-PRUEBAS-MANUALES` A9 y `syncStatus.ts`).

## 14. Anexo: estructura del JSON simulado
`trabajador\<V001..V005|E001>\dia-<n>-<fecha>.json` (+ `semana.json` por trabajador y `SEMANA-RESUMEN.json`). Vendedor: `visits[]` (llegada/salida/resultado/esfuerzo), `sales[]` (items, total, modo contado/fiado/mixta, `paid`, `credit`, `dueDate`, `oversellConfirmed`, `syncState`, `workdayBatch`), `creditPayments[]` (abonos con `creditsOpenInThisStore`), `saleEdits[]` (motivo, delta, `alreadySentToPc`, `pcDecision`), `returnReports[]` y `regrets[]` (validación del PC), `sync` (eventos, lotes), `inventoryAndRouteEvents[]`, `uncomfortableCases[]`, `summary`. Entregador: `deliveries[]` con `amountDue`, `result` y `visibleItemsToDeliverer: null` (hueco del contrato). Totales: **1.625 visitas, 1.509 ventas (≈ $160 M), 183 abonos, 68 ediciones, 76 devoluciones, 34 arrepentimientos, 164 fiados + 175 mixtas, 1 día con 2 lotes, 1 día sin internet, 1 cambio de ruta**.
