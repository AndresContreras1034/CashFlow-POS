# Guía de pruebas manuales — 22-12-2026

**Para qué sirve:** hoy se construyó mucho y **nada se ha visto en una pantalla real ni en un celular**. Todo lo de abajo está "verde" solo en pruebas automáticas (tsc/vitest/Rust), que no ven pantallas, sonido, vibración ni el plugin SQL real de Tauri. Esta guía te dice qué probar a mano, en qué orden y qué hacer si falla.

**Cómo está armada:** ordenada por riesgo (dinero y pérdida de datos primero). Cada prueba dice dónde correrla (PC / Cel / Ambos), de qué rama depende y si **ya existe** o **todavía no**.

**Fuentes:** DIARIO.md (hasta 23:03), ESTADO-SESION.md, PENDIENTES-USUARIO.md, BACKLOG-PROXIMA-SESION, auditorías, diseños, y los docs de `wt-movil-integracion/docs` y `wt-pc-integracion/docs`. Lo que no pude comprobar está marcado como **(sin verificar)**.

---

## 0. Antes de empezar

### 0.1 Qué existe de verdad hoy (según git, a las 23:05)
| Qué | Dónde está | ¿Se puede probar? |
|---|---|---|
| Todo el celular nuevo (M1–M4, nav, whatsapp, informes, feedback 1 y 2, compat, stock V7, fiados V8, UI) | rama `feat/movil-integracion` (wt-movil-integracion), commit `48a80ab`. Verificada solo con tsc + vitest (108 archivos / 990 pruebas) | **Sí**, pero hay que compilar un APK de prueba (no existe todavía: el APK vigente es el `2026-12-22d`, anterior a todo esto) |
| PC: tamaño de letra sin zoom, notificaciones, Fiados/Deudas, devoluciones por validar (migr. 072/073), presentaciones como cualidad (migr. 074 + UI), feedback de botones | rama `feat/pc-integracion` (wt-pc-integracion), commit `0c7d3bc`. tsc + vitest 74/512 leídos en una verificación previa al merge de feedback (**re-verificar**) | **Sí**, hay que correr la app de esa rama (`tauri dev`) |
| PC P0 (migr. 076/077, capacidades `capabilities`, fiado sin invalidar la jornada) | `feat/pc-p0` — **sin commit, 16 archivos modificados sueltos** | **NO existe aún** |
| PC compra por cajas (migr. 075) | `feat/pc-compra-cajas` — **sin commit, 8 archivos sueltos** | **NO existe aún** |
| PC snapshot con cajas (`base_barcode`/`units`) | `feat/pc-snapshot-cajas` — **sin commit, 2 archivos sueltos** | **NO existe aún** |
| PC P1–P5 (informes con fiado, devoluciones atribuidas en el PC, **ediciones de venta**, etiquetas «Editada», verificación) | No hay rama creada | **NO existe** |
| "Entrada por proveedor" (paso 5, UI) | No hay rama | **NO existe** |
| `pc-viaje` (H-03, H-05, H-06, H-07, H-08: relé ilegible, republicar inventario, retroceso modo "ambos") | No hay rama | **NO existe** |
| Relé: coalescedor (P3+P6) | `perf/rele-coalescer` (repo `rele-render`), **sin desplegar**; el Worker en producción sigue siendo el de contrato 1.2 | Producción **sí**, mejora **no** |
| Celular P2 (V9 con índices) | `feat/movil-perf2` recién creada, **0 commits propios** (solo `scripts/bench-p2.ts` sin añadir) | **NO existe** |

> **Consecuencia importante:** el celular de integración sabe emitir fiados, ediciones, devoluciones atribuidas y `regret`, pero **el PC de integración todavía no importa ediciones ni devoluciones atribuidas, y no declara `capabilities`** (falta P0). Por eso las pruebas que mezclan celular nuevo + PC marcadas con 🔴 **no deben hacerse hasta que P0 (y P2/P3 para ediciones) estén integrados**.

### 0.2 Leyenda
- ✅ **Listo para probar** (la rama está integrada y comprobada por pruebas automáticas).
- ⏳ **Depende de rama no integrada** — no pruebes todavía; anotado qué falta.
- 🔴 **Riesgo alto** (dinero o pérdida de datos).
- 🔊 / 📳 = lo que debe oírse / sentirse.

### 0.3 Preparación (una sola vez)
1. **Respaldo del PC:** copia de la base y de las claves (`node scripts/respaldar-claves.mjs respaldar <carpeta>`) y respaldo desde Ajustes → Copias de seguridad. Las migraciones 072–074 se aplican al abrir la rama nueva.
2. **Usa SOLO la base de prueba** (`pos_db_ayer`, puerto 5433, respaldos en `C:\Users\AndresContreras\CashFlow-respaldos\`) para el PC. No abras la rama nueva sobre tu base real hasta terminar esta guía.
3. **Un celular de prueba** (no el de un vendedor). Si hay APK anterior instalado y la firma es provisional, **instalar encima obliga a desinstalar y pierde ventas sin enviar** (docs/FIRMA-APK.md): envía todo antes.
4. Ten a mano una **hoja con 5–10 productos** (stock inicial conocido) y 2–3 clientes de prueba (uno con teléfono real tuyo para WhatsApp).
5. Anota **cada fallo con: pantalla, qué hiciste, qué esperabas, qué pasó, captura**. Eso es lo que hay que pasar a un agente.

---

## 🛑 ADVERTENCIAS DE COMPATIBILIDAD (léelas antes de instalar nada)

1. **NO instalar el APK nuevo en el celular de un vendedor real** hasta que el PC admita fiados y ediciones (P0 integrado, y P2/P3 para ediciones). Motivo (auditoría H-01/H-02, ya verificado en el código del PC de ese momento):
   - Con el **PC actual** (`desktop-dulceria`), **una sola venta con fiado hace que se rechace la jornada entera** (el PC exige pagos = total).
   - Las **ediciones de ventas enviadas se descartan en el PC**, mientras que el celular las da por aplicadas → descuadre de inventario.
2. **Capacidades:** el celular de integración solo emite lo que el PC declara en `agenda.json` → `capabilities` (`fiados`, `saleEdits`, `returnAttribution`, `regret`; ver `docs/CONTRATO-CAPACIDADES.md`). Campo ausente = PC viejo = todo apagado. Efecto esperado con un PC sin P0: el celular **solo ofrece «Pagado»**, avisa «El PC aún no admite fiado: actualiza el PC», bloquea «Editar venta» en ventas ya enviadas y no ofrece «Arrepentimiento». Si ves lo contrario (ofrece Fiado contra un PC sin P0), **es un fallo grave: para y avisa**.
3. **Orden de despliegue seguro:** primero PC (P0+P2+P3 y capacidades en `1`), luego celular. Nunca al revés.
4. **Un PC nuevo con celulares viejos (APK anterior)** es seguro: todos los campos nuevos son aditivos (G1 de CASOS-DE-USO).
5. El **código secreto del relé** (`OFFICE_BOOTSTRAP_CODE`) sigue en el Worker: bórralo tras dar de alta el PC (`npx wrangler secret delete OFFICE_BOOTSTRAP_CODE`).
6. El **APK se compila UNA sola vez, al final** (decisión tuya). El `.cfkeys` viejo con contraseña filtrada en un chat debe reemplazarse.

---

# PARTE A — 🔴 Dinero y pérdida de datos (primero)

## A1. 🔴 Celular: cobro Pagado / Fiado / mixto — ✅ (rama `feat/movil-m2`, en integración)
**Dónde:** Celular. **Aislado** (sin PC) primero, con PC después (ver A9).
**Pasos**
1. Vender un producto de $150.000 a un cliente de prueba.
2. Verifica que **no hay** métodos de pago ni la pantalla del billete/cambio. Solo dos botones grandes: **Pagado** y **Fiado**.
3. **Pagado:** confirmar. Debe quedar la venta completa, sin deuda.
4. **Fiado total:** elegir Fiado, pagar ahora $0 → «Queda fiado: $150.000». Vencimiento opcional. Confirmar.
5. **Mixto:** Fiado, "¿Cuánto pagó ahora?" = $100.000 → «Queda fiado: $50.000». Confirmar.
6. Probar bordes: pago ahora > total (debe impedirlo), pago negativo, vencimiento anterior a hoy.
**Debe verse:** totales exactos (pagado + fiado = total, sin centavos perdidos); la venta en Historial con chip «Fiado $X»; en Caja/Informes el **pagado** cuenta como cobrado y el fiado **no**.
**Debe oírse/sentirse:** 🔊 tono suave de éxito + 📳 vibración corta al confirmar (ver Parte B).
**Si falla:** no sigas vendiendo con fiado. Anota monto, captura y si el total del informe ≠ suma de ventas. Puedes volver a "solo Pagado" apagando `fiados` (viene apagado sin PC con P0).
**Con el PC actual (sin P0):** debe aparecer «El PC aún no admite fiado» y NO ofrecer Fiado. Verifica esto aparte (es la protección H-01).

## A2. 🔴 Celular: "venta exige cliente" — ✅ (`feat/movil-ui`)
1. En Ventas intenta iniciar una venta **sin elegir cliente**. No debe existir «Vender sin cliente».
2. Crea un cliente nuevo desde la venta y vende.
3. Cliente existente con teléfono: confirmar que sigue disponible.
**Falla si:** aún aparece la opción o se puede confirmar sin cliente → anota la ruta exacta.

## A3. 🔴 Celular: devolución atribuida a una venta — ✅ celular (`feat/movil-m3`) / ⏳ PC (P2 no existe)
**Pasos (solo celular):**
1. Haz una venta de 3 productos a un cliente. Ve a Informes → Devoluciones.
2. Orden esperado: **tienda → venta de origen** (lista de ventas de esa tienda) **o «Sin venta registrada»** → tipo (Devolución / «Se arrepintió») → productos de esa venta **con tope** (no más de lo vendido) → motivo → nota.
3. Devuelve 1 unidad de un producto; guarda. Intenta devolver más de lo vendido (debe bloquearlo). Haz una **segunda** devolución parcial de la misma venta: la suma no debe superar lo vendido.
4. En Historial, esa venta debe mostrar chip «Devolución» y filtro «Con devolución».
5. El informe debe mostrar estado **Pendiente** (aún no validado por el PC).
**Cuidado:** «Arrepentimiento» solo se ofrece si el PC declara `regret`; con PC viejo no debe aparecer (H-04).
**⏳ No pruebes todavía:** que el PC cuadre la devolución con la venta, el tope en el PC, «Vincular a venta…», «Registrar devolución de dinero» → eso es P2 (no existe). Lo único del PC que hay hoy: la bandeja «Devoluciones por validar» (migr. 072/073, ver A6).
**Si falla:** anota qué venta, cuánto y el mensaje; una devolución mal atribuida duplica stock.

## A4. 🔴 Celular: editar una venta — ✅ celular (`feat/movil-m4`) / ⏳ PC (P3 no existe)
1. **Venta aún NO enviada al PC:** edítala (cambia cantidad de una línea). Debe viajar como venta normal ya con la corrección. Verifica stock del celular (Δ correcto) y total.
2. **Venta ya enviada:** el botón «Editar venta» debe estar **bloqueado** si el PC no declara `saleEdits` (con el PC de hoy lo estará). **Esto es lo correcto hoy.**
3. Si editas una venta con fiado: no se puede bajar el fiado por debajo de lo ya abonado ni cambiar el id del fiado (**riesgo anotado por el agente: seguimiento pendiente, puede NO estar bloqueado** → pruébalo y reporta).
**⏳ No pruebes:** «Edición sin respuesta del PC», la etiqueta «Editada» en el PC, la bandeja de ediciones. Esas piezas del PC (P3, P4) no existen. Una edición enviada sin decisión del PC se queda «pendiente» y su Δ de inventario sigue restando — esperado, no es fallo.

## A5. 🔴 Celular: panel Fiados y abonos — ✅ (`feat/movil-fiados`, esquema V8)
1. Entra a **Fiados** (acceso rápido en Inicio), distinto de **Deudas**. Debe listar por tienda: saldo, vencimiento, estado (Al día / Vencido / Pagado).
2. Abre una tienda con el fiado de $50.000 (de A1). Registra un abono de $20.000 → saldo $30.000. Prueba abono > saldo (debe impedirlo), fecha futura, fecha anterior al fiado (debe impedirlo).
3. Sin la capacidad `fiados` (PC sin P0): el panel avisa «El PC aún no admite fiado», no deja abonar; los abonos ya guardados esperan sin perderse.
4. Haz respaldo y restauración en el celular: el saldo debe coincidir (los abonos están en `credit_payments`).
**Falla grave si:** saldo ≠ monto − abonos, o un abono desaparece al reiniciar la app.
**⏳ No hay manera de confirmar todavía que el PC recibe `creditPayments`** hasta integrar P0 (ver A9).

## A6. 🔴 PC: panel Fiados y devoluciones por validar — ✅ (`feat/pc-fiados`, migr. 072/073, en `feat/pc-integracion`)
1. Abre la rama `feat/pc-integracion` sobre la **base de prueba** (se aplican migraciones 072–074; haz el respaldo antes).
2. Menú: **Fiados** separado de **Deudas**. Crea/ve un fiado de prueba, registra un abono, verifica saldo y estado.
3. **Devoluciones por validar:** aparece la bandeja; para una devolución declarada, probar **aceptar**, **ajustar cantidades** y **rechazar con nota**. El stock del PC solo debe volver al aceptar. Cada decisión queda en Auditoría.
4. Informe de devoluciones: totales por producto/motivo.
**Estado de las pruebas:** `fiados_integration` 7/7 y `return_validation_integration` 5/5 pasaron en Rust; clippy limpio (editado de nuevo después: revisión final pendiente). **No** está probado en pantalla.
**Falla:** si el stock sube al declarar (antes de validar) o el saldo no cuadra → no usar con dinero real.

## A7. 🔴 PC: compras por cajas (E9) y Entrada por proveedor — ⏳ NO EXISTE
- `feat/pc-compra-cajas` (migr. 075) tiene solo **cambios sin commit**; el paso 5 (UI «Entrada por proveedor») **no está lanzado**.
- **No pruebes** el selector «Comprar en: Unidad / Caja ×12», ni el botón «Entrada por proveedor» en Inventario. Hoy la factura de compra sigue siendo en unidades.
- **Cuando se integre:** comprar 3 cajas ×12 → stock +36 unidades, costo por unidad = costo caja ÷ 12 (sin centavos perdidos), deuda con el proveedor si queda Pendiente, reenviar no duplica (idempotencia).

## A8. 🔴 Celular: stock con 2000+ productos (V7) — ✅ rama, ⚠ riesgo abierto
**Por qué importa:** el disparador SQL `snapshots_flatten` que rehace la tabla `snapshot_products` **solo se probó con `node:sqlite`, NO dentro del plugin SQL de Tauri en un Android**. Si falla, el inventario se vería vacío o desfasado (pérdida de visibilidad de stock).
**Pasos (en un Android real):**
1. Genera un inventario grande (2000–6000 productos; el PC de prueba tiene ~334; puedes usar un JSON de prueba).
2. Recíbelo en el celular. Debe decir cuántos productos recibió (**«Productos recibidos: N»**) y **N = los del PC**. Cuenta contra el PC.
3. Abre Ventas/Productos: la lista aparece rápido (mediciones en PC de desarrollo: 2000 prod ≈ 43 ms; en celular **sin medir**). Anota cuánto tarda en celu de gama baja; si pasa de ~1 s, repórtalo.
4. Vende 3 productos: el stock de cada uno baja exactamente lo vendido.
5. Recibe un **inventario nuevo** (publica desde el PC): el stock se actualiza y **no descuenta dos veces** las ventas ya aplicadas.
6. Actualiza la app sobre una instalación previa con datos (migración V6→V7→V8): tus productos y stock siguen ahí.
7. Respaldo + restauración: el stock se rehace.
**Falla:** lista vacía tras recibir inventario, stock distinto al del PC, o app lenta/colgada al abrir. → Esto es lo más urgente de reportar; no distribuir APK.
**Nota de rendimiento:** hay un fallo de tiempo intermitente en la prueba "stock de 2000 productos" (umbral 3 s) bajo carga de la suite; no es un fallo de lógica, pero indica que en equipos lentos el umbral es justo.

## A9. 🔴 El viaje de punta a punta (vender en el celular → llega al PC → baja el inventario → vuelve al celular)
Esta es la prueba que más importa y la que **nunca se ha hecho** (BACKLOG-VIVO §1). Hazla **dos veces**: por Drive y por relé.

### Preparación
- PC: rama estable de hoy **con base de prueba**. Celular: APK de prueba. Un producto "RTEST" con stock 10.
- Decide qué PC usarás: **(a) el PC de hoy (`desktop-dulceria`) con el celular de integración** → solo funcionará con **Pagado**, sin fiado ni ediciones (esto verifica la protección de compatibilidad); **(b) el PC integrado + P0 cuando exista** → recién ahí se prueba fiado/edición/devolución.

### Pasos (versión por **Drive**)
1. PC: publica el inventario. Anota cuántos productos salen.
2. Celular: «Sincronizar ahora». Debe mostrar **«Productos recibidos: N»** y **N = PC** (con la corrección de SKU/id, 334 de 334, antes llegaba 1 de 334).
3. Celular (también **sin internet**, modo avión): 2 ventas Pagado de RTEST (1 y 2 unidades). Vuelve la red.
4. Celular «Sincronizar ahora»: cola → Drive. 🔊/📳 al terminar.
5. PC: en ≤ 30 s debe salir «Llegaron N venta(s)». Revisa **Ventas por día**: coinciden **cantidad y total** con el celular.
6. PC: inventario de RTEST = 10 − 3 = **7**.
7. PC publica inventario nuevo (automático tras 4 s, o forzado) → celular sincroniza: RTEST = **7**, **no 4** (no debe descontar las 3 dos veces).
8. Reenvía/«Reenviar» la misma jornada: **no duplica** ventas (idempotente).
9. Comparar: total celular = total PC (Ventas por día).

### Versión por **relé** (https://rele.toonkirby01.workers.dev)
- Misma secuencia con transporte **Relé** (y luego **Ambos**). Requiere **alta del PC** hecha y el código de vinculación de 8 letras; luego borrar el secreto `OFFICE_BOOTSTRAP_CODE`.
- ⚠ Riesgos conocidos **sin corregir** (H-03, H-07, H-08, H-09; los arregla `pc-viaje`, **no existe**): (i) un mensaje que el PC no puede abrir se rechaza **y se confirma** → se pierde; (ii) el inventario **no se republica solo** tras ventas/devoluciones/conteos/compras hechas en el PC → publícalo a mano y comprueba; (iii) en modo «Ambos» un inventario viejo puede pisar al nuevo; (iv) el límite de 512 kB (`applied_shift_ids` sin tope) aparece tras ~50 días con 5 vendedores.
- **No pruebes** que el relé aguante muchos vendedores: el coalescedor (`perf/rele-coalescer`) **no está desplegado**.

### Qué anotar
Hora de cada paso, números (N de productos, totales), y si algo "dice sincronizado pero llegó vacío".
**Si falla:** guarda la jornada firmada del celular (Exportar), no borres la cola; reporta con captura de «Ventas por resolver» en el PC.

## A10. 🔴 Datos: migraciones y respaldos
1. PC: antes de abrir la versión nueva sobre datos reales, respaldo propio y `migration_upgrade` (cubre solo parte). Migraciones 055–074 sin aplicar sobre tu base real.
2. Prueba restaurar un respaldo con migraciones 061–074 (CASOS H3: **no probado**).
3. Celular: instala encima de una versión con datos (V8) y comprueba que ventas pendientes siguen ahí.

---

# PARTE B — Feedback de botones (requisito fundamental tuyo)

> Lo que pediste: «le doy a sincronizar y no sale nada». **Todo esto está construido pero nunca se vio ni se oyó** (tonos WebAudio, vibración, layout). ✅ Celular: `feat/movil-feedback` + `feat/movil-feedback2`. ✅ PC: `feat/pc-feedback`.

**Qué debe pasar en CADA botón cubierto:**
1. Al pulsar: **deshabilitado inmediato** (no doble clic), **anillo girando + texto «Sincronizando…»** (mínimo 500 ms visibles).
2. Al terminar bien: ✓ + mensaje de resultado (se quita solo a los 6 s) + 🔊 tono suave ascendente + 📳 vibración corta (celular).
3. Al fallar: mensaje con motivo (**no desaparece**), 🔊 tono grave doble, botón **«Reintentar»**.
4. Ajuste **«Sonidos y vibración: Activados / Silencio»** (por defecto Activado): en celular junto al ajuste de barra de navegación; en PC en Ajustes → Apariencia («Sonidos»). Con Silencio, nada suena ni vibra pero el resultado visual sigue.
5. Con «reducir animaciones» del sistema: sin giro del anillo.

### B1. Celular — probar en este orden
| Acción | Dónde | Debe verse |
|---|---|---|
| **Sincronizar ahora** (Drive) | Sincronización | «Sincronizando…» → «N jornada(s)/productos…» o «Sin novedades» |
| **Sincronizar ahora** (relé), **Probar conexión**, **Vincular**, **Olvidar relé** | Transporte | resultado por botón |
| **Reenviar** jornada rechazada | Sincronización | si no reenvía nada, queda como **error** (no ✓ falso) |
| «Soy <nombre>» / «Usar este vendedor» | Vincular con PC | ✓ o error |
| «Enviar ahora» del aviso | Aviso de sincronización | antes tragaba el error: ahora lo muestra |
| Guardar / Restaurar respaldo | Respaldo | con reintento |
| **Compartir PDF por WhatsApp** | Historial | ver B3 |
| Eliminar informe | Informes | confirmación; **cancelar NO ejecuta ni dice «Listo»** |
| «Ya salí», Retomar venta en espera, Asignar cliente, Reimprimir, Cerrar sesión, «Olvidé mi PIN» | varios | mensajes de la lista de FEEDBACK-ACCIONES |
| Confirmar venta, Anular/devolver, guardar edición | Ventas/Historial | **solo sonido** (parcial, sin mensaje nuevo) |
**Aceptar huella:** **en el celular NO existe** botón «Aceptar huella» (la huella solo se muestra como dato). Se acepta en el **PC** (B2).

### B2. PC
| Acción | Dónde |
|---|---|
| **Revisar ahora** → «N jornada(s) nueva(s)» / «Sin novedades» | Sincronización |
| **Sincronizar ahora** (publicar inventario + revisar) | Sincronización |
| **Aceptar este celular / Vincular este celular (huella)** | revisión de importación y aviso automático |
| Agregar N jornada(s), Descargar inventario JSON | Sincronización |
| Revocar celular, exigir firma | Celulares vinculados |
| Relé: probar, guardar, registrar PC, invitaciones, rotar claves, quitar relé | Ajustes → relé |
| Reintentar/descartar venta pendiente | Pendientes |
| Guardar ajustes, hacer backup, restaurar, buscar actualizaciones | Ajustes |
| Anular venta/devolución, registrar devolución | Historial / Devoluciones |
**Para cada una:** pulsa, observa anillo → resultado → sonido. Fuerza un **error** (apaga internet, URL mala) y verifica el tono grave, el mensaje persistente y «Reintentar».
**No cubiertos (no esperes feedback nuevo):** Inventario/VariantForm, compras/proveedores, clientes, deudas, entregas, nómina, cierre semanal (lista en `docs/FEEDBACK-ACCIONES`); usan los toasts de antes.

### B3. Compartir PDF por WhatsApp — ✅ (`feat/movil-whatsapp`) con límite conocido
1. Historial → venta de un cliente **con teléfono** → «Compartir PDF por WhatsApp».
2. Esperado: se **genera y guarda el PDF** y se **abre WhatsApp con ese número** (`wa.me`). **El PDF hay que adjuntarlo a mano con el clip** (WhatsApp no permite adjuntar por enlace). Eso **no es un fallo**: es el límite actual. Adjuntarlo de un toque exige cambio nativo (Rust/Kotlin: `share_file`) → APK nuevo; anotado como mejora futura.
3. Cliente **sin teléfono:** debe avisar, no abrir WhatsApp con número vacío.
4. Probar con WhatsApp no instalado: mensaje de error, no silencio.
**Falla:** no abre nada / abre con número equivocado / PDF con totales distintos a la venta.

---

# PARTE C — Pantallas del PC

## C1. Tamaño de letra (Normal / Grande / Muy grande) — ✅ `feat/pc-ui` (en integración)
**Cambio masivo (74 archivos CSS, 808 `font-size` de px a rem): máximo riesgo visual.**
1. Ajustes → Tipografía. Prueba **Pequeño (90 %), Normal, Grande (115 %), Muy grande (130 %)**.
2. **Debe cambiar solo el texto**, **no** la resolución ni el tamaño del "lienzo": iconos, imágenes y contenedores no deben agrandarse como un zoom; la ventana no debe "saltar" de resolución. **Normal debe verse igual que antes.**
3. Mira, en cada tamaño y en ventanas **1024×600, 1280×800 (por defecto) y 1920×1080**: Caja/Ventas, Inventario, Proveedores (compras), Reportes, Trabajadores, Auditoría, Configuración, modales y tour.
4. Busca: texto recortado/desbordado, botones montados, barra lateral sin ancho suficiente, tablas con scroll horizontal (PurchasePanel 870 px, ProductsTab 720 px, ReceiveDialog 690 px), columnas fijas (`.shortages-qty` 84 px, `.audit-col-time` 84 px).
5. Cambia de tamaño con la app abierta y reinicia: se conserva y no queda ningún `zoom` residual.
**Conocido (no es sorpresa):** ~26 usos de `calc(Nvh / var(--ui-zoom,1))` quedaron como código muerto inofensivo; texto de gráficos (Recharts) e emojis NO siguen el tamaño; PDFs no dependen del ajuste; la ventana no tiene `minWidth/minHeight`.
**Si falla:** captura con tamaño + resolución + pantalla. Si "Normal" cambió respecto a antes, es regresión → avisar de inmediato.

## C2. Panel de notificaciones — ✅ `feat/pc-ui` (PC) y `feat/movil-ui` (celular)
1. Abre el panel (campana). Pulsa **fuera**: se cierra (`pointerdown` global). **Escape** también.
2. Pulsar **dentro** del panel **no** lo cierra. Abrir/cerrar rápido no deja el fondo oscuro pegado.
3. Mismo en el celular (toque fuera / Escape no aplica).
4. Con tamaño de letra Muy grande: el panel no se sale de la pantalla.

## C3. PC: presentaciones como cualidad (caja / media caja) — ✅ `feat/pc-presentaciones-cualidad` (074) + `feat/pc-ui-presentaciones`
1. Ficha de producto: **ya no existe** la pestaña «Presentaciones». En la **ficha de cada variante**, sección **«¿Viene en cajas o paquetes?»**.
2. «+ Agregar presentación» con atajos **Caja**, **Media caja** (propone mitad de unidades solo si es entero), **Otra…**. Casillas **«La compro así / La vendo así»**. Texto de ayuda: *«El inventario siempre se cuenta en unidades»*.
3. Caja ×12 con precio por unidad $1.000 → precio de caja $12.000 por defecto; «Avanzado» abre regla/redondeo.
4. En tabla de variantes: stock como **«96 u · 8 cajas ×12»**.
5. Al **crear** una variante: «Trae caja de __ unidades» crea «Caja ×N» y código `PR{id}`.
6. **Datos viejos:** abre un producto que tenía presentaciones (migración 066): siguen ahí (migr. 074 es aditiva). Si una presentación tenía ventas, editar unidades debe bloquearlo («crea otra y desactiva esta»).
7. Lista general de Inventario: no debe cambiar ni ir más lenta.
**⏳ No pruebes** que el celular reciba `base_barcode`/`units` de cajas ni venda por caja (paso 3 sin commit). En el celular de hoy las cajas **no cruzan stock** hasta recibir inventario con ese paso.

## C4. PC: Fiados — ver A6. Compras por cajas — ver A7 (⏳).

## C5. PC: lo que NO debe probarse aún
Etiquetas «Editada»/«Devolución» en Historial (P4), bandeja de ediciones (P3), informes con «Pagado (sin método)» (P1), `capabilities` visibles en la agenda (P0), republicación automática del inventario (pc-viaje), relé con coalescedor.

---

# PARTE D — Celular: pantallas

## D1. «Productos recibidos: N» (inventario) — ✅ `feat/movil-ui` + SKU/id (`desktop-dulceria` 2d0f148)
Ver A8 / A9. Antes decía «sincronizado» aunque llegara vacío. Pruébalo con un inventario **vacío** del PC: debe avisar que llegó 0, **no** «todo bien».

## D2. Informes con resumen — ✅ `feat/movil-informes`
1. Informes abre en la pestaña **Resumen** (predeterminada) con 3–4 cifras arriba y chips **Hoy / Semana / Mes**.
2. Cambia chips: las cifras deben coincidir con tu Historial/Caja del mismo período (cálculos no se tocaron). Detalle en secciones **plegables**.
3. Con tamaño de pantalla pequeño: sin saturación (era la queja).
**Falla:** cifras que no cuadran con las ventas, o el resumen vacío con ventas existentes.

## D3. Barra lateral (riel) — ✅ `feat/movil-nav`
1. Ajuste **Inferior / Lateral** (junto al de sonidos). Prueba **Lateral**: riel vertical, **no debe encimarse con el contenido** (el intento anterior se revirtió justo por eso).
2. Prueba en vertical y horizontal, con teclado abierto en Ventas, y en pantallas chicas. Vuelve a **Inferior**: todo igual que antes.
3. Se conserva tras cerrar la app.

## D4. Productos recibidos / notificaciones — ver D1 y C2.

## D5. Recorredor / modo entregador
Fuera de alcance de hoy (panel «por definir»). Solo verifica que lo existente (agenda, entregas) **no se rompió**: Hoy/Atrasado/Mañana y registrar resultado de entrega.

---

# PARTE E — Compatibilidad y casos de borde de sincronización

## E1. Capacidades (con el PC de hoy, sin P0) — ✅ comportamiento defensivo del celular (`feat/movil-compat`)
1. Con PC sin `capabilities`: confirma que el celular **no ofrece Fiado ni Arrepentimiento y bloquea editar ventas enviadas** (A1/A3/A4).
2. **⏳ Cuando exista P0:** agenda con `{"fiados":1}` → celular ofrece Fiado y la jornada con `creditSales` se importa completa; quitar `fiados` → vuelve a solo Pagado y **retiene** las ventas con fiado pendientes (no se pierden).
3. La agenda del PC debe llevar `capabilities` **también para trabajadores sin tareas** (si no, el celular no sabe nada y deja todo apagado).

## E2. Visitas duplicadas (H-06) — ✅ lado celular
Reenviar una jornada: la visita de la misma llegada no debe duplicarse en el PC. **(Una vez, en la transición, puede verse una visita duplicada con id viejo + id nuevo: esperado.)** El `UNIQUE` del lado PC es parte de `pc-viaje` (⏳).

## E3. Rechazos al celular (H-10) — ⏳
El PC debe emitir `returnValidations` `rejected` con nota para que el celular muestre «Rechazado por la oficina». Hoy los rechazos solo quedan en el PC. Pruébalo **cuando exista P2**.

## E4. Reloj desfasado (H-15), dos celulares del mismo vendedor (H-12), PC apagado varios días (G7)
Sin defensa o sin definir (ver CASOS-DE-USO A10, A12, G7). No son pruebas de hoy; solo no te sorprendas.

---

# PARTE F — Orden sugerido de la jornada de pruebas

| # | Prueba | Dónde | Tiempo aprox. | ¿Lista? |
|---|---|---|---|---|
| 1 | Respaldos y preparación (0.3) | PC | 15 min | ✅ |
| 2 | A8 Stock 2000+ y «Productos recibidos» en Android real | Cel | 30 min | ✅ (riesgo SQL) |
| 3 | A2 + A1 Cobro Pagado/Fiado/mixto + cliente obligatorio (sin PC aún) | Cel | 20 min | ✅ |
| 4 | E1 Capacidades contra el PC de hoy (protección H-01) | Ambos | 15 min | ✅ |
| 5 | A9 Viaje punta a punta con **Pagado** por Drive, luego por relé | Ambos | 45 min | ✅ (con límites) |
| 6 | A3, A4, A5 Devolución, edición, fiados (aislados en celular) | Cel | 30 min | ✅ celular / ⏳ PC |
| 7 | A6 Fiados + devoluciones por validar en el PC | PC | 30 min | ✅ |
| 8 | C1 Tamaño de letra ×3 tamaños × 3 resoluciones | PC | 45 min | ✅ |
| 9 | C2 Notificaciones, B1/B2 feedback de botones, B3 WhatsApp | Ambos | 40 min | ✅ |
| 10 | C3 Presentaciones en la ficha | PC | 20 min | ✅ |
| 11 | D2 Informes, D3 Riel lateral | Cel | 20 min | ✅ |
| — | A7, fiado/edición contra PC (P0–P3), pc-viaje, relé coalescido | — | — | ⏳ **no pruebes todavía** |

**Antes de dar el celular a un vendedor real:** debe estar integrado P0 (mínimo) y P3 si quieres editar ventas enviadas; verde en A9 con fiado; stock V7 verificado en un Android real (A8); y APK compilado una sola vez con firma de entrega (`docs/FIRMA-APK.md`).

## Qué NO se pudo verificar al escribir esta guía
- No abrí ninguna app ni APK; todo lo escrito sobre "debe verse/oírse" viene de los documentos de cada agente (FEEDBACK-ACCIONES, BARRIDO-UI, RENDIMIENTO-CELULAR-P1, FIADOS-MOVIL, CONTRATOS) y del DIARIO, no de observación.
- No volví a correr tsc/vitest/clippy; cito los resultados del DIARIO (celular 108/990; PC 74/512 previo al merge de feedback).
- No confirmé que `feat/pc-integracion` compile con todos los merges recientes (el último, `pc-feedback`, no tiene verificación integrada registrada).
- No sé si el PC de `desktop-dulceria` publica algún `capabilities` (según el contrato, no).
- Los tiempos aproximados son estimaciones mías.
