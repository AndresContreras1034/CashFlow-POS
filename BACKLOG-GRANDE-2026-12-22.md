# BACKLOG GRANDE — CashFlow POS distribuidora (celular + PC + relé) · 22-12-2026

Fuente única de «todo lo que deberíamos hacer». Reúne: tu backlog del 22-12, el backlog vivo del 21-12, los diseños (proveedor/presentaciones; devoluciones/edición/cobro), las dos auditorías de hoy (viaje/integridad/idempotencia H-01…H-21; rendimiento R-01…R-18) y lo que salió de la sesión.

**Leyenda de estado:** ✅ hecho e integrado (rama de integración, verificado) · 🔄 en curso (agente trabajando) · ⏳ listo para lanzar (depende de algo) · ⬜ pendiente sin empezar · 👤 solo tú.
**Etiquetas:** [C] celular · [PC] computador · [R] relé · [A] ambos/varios. **Esfuerzo:** S (<½ día) · M (1-3 días) · L (>3 días).
**Regla de oro:** nada se ha visto en pantalla real; ✅ significa «probado con pruebas automáticas», no «visto funcionando».

---

## 0. Puerta de salida a producción (bloquea dar el celular a un vendedor)

| # | Qué | Estado |
|---|---|---|
| 0.1 | **[A] El PC debe admitir lo que el celular ya envía** (fiado `creditSales`/`creditPayments`, ediciones `saleEdits`, `regret`, atribución). Hoy el PC desplegado rechaza la jornada ENTERA con una venta fiada (H-01). Regla: no instalar el APK nuevo hasta cerrar P0–P3 o hasta verificar las capacidades. | 🔄 P0 en cola de camión; P1-P3 ⏳ |
| 0.2 | **[A] Capacidades (`capabilities`) emitidas por el PC** en `agenda.json` para TODOS los vendedores (aunque no tengan tareas): `fiados`, `saleEdits`, `returnAttribution`, `regret`; cada flag en 1 solo cuando de verdad se cumple. Celular ya las lee y bloquea lo no admitido. | ✅ celular · 🔄 PC (en P0) |
| 0.3 | **[A] Prueba cruzada de contrato (M5):** el celular genera la jornada con su código real y el PC la importa con el suyo, contra una base desechable; incluye fiado, mixto, edición, devolución con venta, regret, pago sin método. Es la prueba más valiosa de todas. | ⏳ tras P0 |
| 0.4 | **[A] Un día completo punta a punta con celular Android REAL** (vender con y sin internet → llega al PC → inventario baja → vuelve al celular sin descontar dos veces), por Drive y por relé. | 👤 + ⏳ |
| 0.5 | **[C] Firma de entrega de Android (keystore)** y procedimiento de actualización del APK (hoy con la firma provisional hay que desinstalar y se pierden ventas sin enviar). | 👤 |
| 0.6 | **[C] Compilar el APK UNA sola vez, al final**, con la misma llave; verificar con `apksigner`; entregar ruta y huella. | ⬜ (al cierre) |
| 0.7 | **[R] Revisión de seguridad + despliegue del relé** (cambios de P3/P6, contrato 1.3 si lo hay). El código secreto de alta SIGUE en el Worker: borrarlo tras dar de alta el PC (`npx wrangler secret delete OFFICE_BOOTSTRAP_CODE`). | 👤 |
| 0.8 | **[PC] Respaldo de claves** (`respaldar-claves.mjs`, dos sitios) y respaldo de la base ANTES de abrir la versión nueva (migraciones 072-077 pendientes de aplicar a la base real). | 👤 |

---

## 1. Integridad de datos e idempotencia (auditoría de viaje)

**Altas**
| # | Hallazgo | Arreglo | Estado |
|---|---|---|---|
| H-01 | Venta con fiado invalida la jornada completa en el PC | `feat/pc-fiados` fusionado + alinear `workday.ts` (frontend) y `mod.rs` (Rust); celular no ofrece fiado sin capacidad | ✅ celular · 🔄 PC (P0) |
| H-02 | Ediciones de ventas enviadas no llegan al PC pero el celular las da por aplicadas | Celular: `decision NULL` = pendiente + bloquear editar enviadas sin capacidad. PC: módulo `sale_edits` + `saleEditDecisions` (P3) | ✅ celular · ⏳ PC |
| H-03 | **[R/PC]** Mensaje del relé que el PC no puede abrir se rechaza Y se confirma: pérdida irrecuperable (90 días de «duplicado») | El PC NO confirma `unreadable` por clave desconocida; alerta visible; el celular reintenta si `acked` sin importación | ⏳ tras P0 (agente `pc-viaje`) |
| H-04 | Informes `regret` y atribución a venta se pierden | Migración (CHECK + REASONS + campos); celular ya no los envía a un PC sin capacidad | ✅ celular · ⏳ PC (P2) |
| H-05 | Resultados de entrega rechazados no dejan rastro | Tabla `delivery_result_rejections`, «Resultados por resolver» en el PC, devolver estado al celular | ⏳ pc-viaje |
| H-06 | Visitas duplicadas (`visit_id` cambia por jornada) | `visit_id` estable en el celular; `UNIQUE` en el PC | ✅ celular · ⏳ PC (UNIQUE) |
| H-07 | Inventario no se republica tras ventas, devoluciones, conteos y compras en el PC | `publish_soon` en cada camino que mueve stock (compras ya en paso 2) | 🔄 compras · ⏳ resto |

**Medias**
| # | Hallazgo | Estado |
|---|---|---|
| H-08 | Inventario viejo puede pisar al nuevo en modo «ambos» (guardia solo con nombres de Drive); `applied_shift_ids` sin tope | ⬜ |
| H-09 | `applied_shift_ids` crece sin límite (supera 512 kB del relé) — ver R-03 | ⬜ (necesita aprobar diseño) |
| H-10 | Rechazo de una venta suelta o informe no se comunica al celular | ✅ celular (estado «Rechazado») · ⏳ PC emitir `returnValidations` rejected |
| H-11 | Jornadas rechazadas por Drive se reenvían en cada arranque | ⬜ |
| H-12 | `device_id = movil-<worker.id>` impide dos celulares del mismo vendedor | ⬜ (decidir) |
| H-13 | «Pagado» llega como efectivo y se pierde `declared:false` | ⏳ P0/P1 (`method_source='default'`) |
| H-14 | Con «solo relé» faltan canales completos | ⬜ |
| H-15 | Sin defensa ante relojes desfasados (celular o PC) | ⬜ |
| H-16 | Cajas viajan sin `base_barcode`/`units` | 🔄 paso 3 |

**Bajas / mejoras:** H-17 colisión de claves del snapshot (barcode de una variante = sku/id de otra) · H-18 cliente borrado deja la venta sin cliente (`Retryable`) · H-19 tiendas nuevas sin documento se duplican · H-20 `export_id` puede no cumplir el patrón del relé · H-21 agenda con entradas dañadas se omiten sin avisar / >200 al día rechaza todo. Todos ⬜.

**Pruebas de contrato a automatizar** (plan E2E de 24 casos en la auditoría): jornada vieja sin campos, con todos, fiado, mixto, pago sin método, edición, regret, reimportación idempotente, dos celulares a la vez, archivo corrupto/duplicado/viejo/parcial, relé inbox/ack/duplicado. ⬜

---

## 2. Rendimiento y escalabilidad (auditoría R-01…R-18)

| # | Qué | Estado |
|---|---|---|
| R-01/R-02 | **[C]** Stock cuadrático + alta de inventario con un commit por producto → tabla aplanada V7 | ✅ (2000 prod: 785→43 ms; 6000: 5779→112 ms; carga en disco 6877→48 ms) |
| R-16 | **[C]** Re-aplicar `perf/movil-sqlite` como V9 (índices por vendedor, `sale_methods`) | 🔄 `feat/movil-perf2` |
| R-05/R-15 | **[R]** Republicar inventario/agenda/config reemplaza mensajes viejos; `/v1/status` con `storage_bytes` | 🔄 `perf/rele-coalescer` (sin desplegar) |
| R-07 | **[R]** Página de inbox 3 MB → 1 MB, límite ≤ 20; no escribir nonce en GET (contrato 1.3, **revisión de seguridad**) | 🔄 (mismo agente) |
| R-06 | **[R]** Sondeo consume escrituras (agota D1 con 29-58 celulares); solo importa si crecen vendedores | ⬜ |
| R-03/H-09 | **[PC+C]** Recortar `applied_shift_ids` con marca de agua `applied_before` + ventana + alerta al 70 % del tope | ⬜ (aprobar diseño) |
| R-04 | **[C]** Una jornada por venta → agrupar con espera 2-5 min (debounce) y envío inmediato al pasar a segundo plano / «Enviar ya» | ⬜ decisión por defecto: debounce 2 min |
| R-14 | **[C]** Trocear jornadas grandes en lotes ≤ 150 ventas (depende de R-04) | ⬜ |
| R-08 | **[PC]** Fusionar `perf/pc-sync` renumerando su migración 061 duplicada a una libre (hoy ≥078) | ⬜ |
| R-11/R-18 | **[PC]** Batch del escáner de Drive sobre el escáner actual con caché; advertir si `truncated` | ⬜ |
| R-09/R-10 | **[PC]** Importación: caché de precios por snapshot, resolver códigos por lotes, inserts en lote; snapshot recorre 3 veces `workday_sales_imports` | ⬜ |
| R-12/R-13 | **[C]** Resumen en SQL (`GROUP BY`) y sellado/cifrado en Rust o Web Worker (hoy JS puro en el hilo principal) | ⬜ |
| R-17 | **[C]** `listProducts` con avances de otros celulares parsea el payload completo | ⬜ |
| — | **[A]** Medir en celular Android REAL de gama baja (2000 productos, 1500/15000 ventas): hoy el factor ×4-×10 es estimado; y CPU/cupos reales de Cloudflare | 👤 + ⬜ |
| — | `backup_restore` intermitente («pg_dump tardó demasiado»): causa y límite | ⬜ |
| — | Reportes del PC con 100 000 ventas (>3 s hoy) | ⬜ (ligado a R-08) |

---

## 3. Funciones del backlog del 22-12

### 3.1 Que TODO viaje (punto 1)
- ✅ Inventario sin código de barras viaja con SKU/id (21/21 pruebas; commit en desktop-dulceria, sin push).
- ✅ El celular muestra «Productos recibidos: N» y avisa si llega vacío.
- 🔄 Cajas con `base_barcode`/`units` (paso 3).
- ⬜ El PC avisa cuando deja productos fuera (por colisión de claves, H-17).
- ⬜ Publicación automática desde los caminos que no la disparan: importación, ajustes, SQL, recepción de jornada (H-07; compras en paso 2).
- ⬜ Pantalla de **estado de sincronización** (ver §6): qué se envió/recibió y cuándo, por canal.

### 3.2 Devoluciones y ventas editables (punto 2)
- ✅ [C] Devolución atribuida a una venta + «Sin venta registrada» con nota + `regret` + validación visible + historial (M3).
- ✅ [C] Editar ventas del vendedor (M4), con bloqueo sin capacidad.
- ⏳ [PC] **P2:** importar y validar devoluciones atribuidas (topes por venta, devolución de dinero sin duplicar stock) · **P3:** módulo `sale_edits` (Δ de stock, fiado, período liquidado → «En revisión», `saleEditDecisions`) · **P4:** historial de ventas con etiquetas «Editada»/«Devolución» y tarjeta de cambios · **P4b:** nómina — ajuste por ediciones de períodos cerrados · **P5:** verificación completa del PC.
- ⬜ [C] M4-seguimiento: no dejar bajar un fiado por debajo de lo abonado; no cambiar el id del fiado al editar (abonos quedarían sin viajar).
- ⬜ Devolución **sin venta previa** y devolución **de dinero** como paso aparte del administrador (parte en P2).

### 3.3 Celular (punto 3)
- ✅ Quitar «Vender sin cliente» · ✅ Barra lateral (riel) detrás del ajuste Inferior/Lateral · ✅ Informes rediseñado (Resumen con chips y secciones plegables) · ✅ PDF por WhatsApp (guarda el PDF y abre wa.me; adjuntar a mano) · ✅ Panel Fiados + abonos (V8).
- ⬜ **Adjuntar el PDF a WhatsApp de un toque:** extender `share_file` en Rust/Kotlin a bytes y `application/pdf` (cambio nativo → APK nuevo).
- ⬜ **Panel del recorredor** (definir; por defecto: solo ruta + ver carga + marcar entregas).
- ⬜ Contador visible de ventas/ediciones/informes **retenidos** por PC sin capacidad (hoy quedan pendientes sin aviso).
- ⬜ Revisar elementos `position: fixed` en Sales, Inventory, SalesHistory (pueden quedar bajo el riel).
- ⬜ Retiro de la parte de escritorio heredada de la rama del celular (caja, turnos, PIN con roles).
- ⬜ `strip`/`lto` en `Cargo.toml` para bajar el APK (19,6 MB hoy).

### 3.4 PC: interfaz (punto 4)
- ✅ Tamaño de letra sin escalar el lienzo (px→rem en 74 archivos) · ✅ Panel de notificaciones se cierra al clic fuera / Escape · ✅ Panel Fiados separado de Deudas.
- ⬜ Corregir lo del barrido estático (`docs/BARRIDO-UI-2026-12-22.md`): anchos fijos en px que recortan texto en Grande/Muy grande, tablas con `min-width` 620-870 px, textos de gráficos y emojis que no siguen el tamaño de letra, tamaño mínimo de ventana en `tauri.conf.json`, ~26 `calc(.../var(--ui-zoom))` que ya son código muerto.
- 👤 Revisar todas las pantallas **en pantalla real** con los 4 tamaños de letra.

### 3.5 Inventario por proveedor (punto 5) y presentaciones (punto 6)
- ✅ Paso 1 (migración 074; casillas se compra/se vende; `PR{id}`) · ✅ Paso 4 (presentaciones como cualidad en la ficha de variante; panel aparte eliminado).
- 🔄 Paso 2 (compra por cajas, migración 075, `publish_soon` tras compra) · 🔄 Paso 3 (snapshot con cajas).
- ⏳ **Paso 5:** interfaz «Entrada por proveedor» (selector de presentación en la compra, botón en Inventario, detalle con cajas) — espera al paso 2.
- ⬜ Paso 7 (opcional): ayuda «se vendió como 3 cajas ×12» en devoluciones.
- ⬜ Fuera de alcance anotado: devolución a proveedor, abono inicial en la compra, cajas en el Excel de importación.
- ⬜ M6: al anular una compra, restaurar el costo si cambió después (decisión tuya).

### 3.6 Cobro simplificado (punto 7)
- ✅ [C] Solo «Pagado» y «Fiado» (mixto), sin métodos ni billete (M2).
- ⏳ [PC] P0-P1: guardar el pago como `method_source='default'`; informes muestran «Pagado (sin método)»; fiado en detalle y factura; agenda resta fiado; comisión sobre el total vendido.
- ⬜ Cuadre de caja con ventas sin método (definir qué entra a «efectivo esperado»).

---

## 4. Feedback en acciones (requisito fundamental del dueño)

- ✅ Primitiva `useAction`/`ActionButton`, sonido WebAudio + vibración (celular), ajuste Activados/Silencio, en PC y celular.
- ✅ Cobertura crítica y segunda pasada en el celular (sincronizar, vincular, reenviar, respaldo, WhatsApp, eliminar, importar, cerrar sesión…).
- ✅ PC: sincronizar/Revisar ahora, Aceptar/Vincular celular (la huella), reintentar/descartar, backups, anular.
- ⬜ **Segunda pasada del PC:** destinatarios, espejo, tarea programada, `SecretField`, proveedores/compras, clientes, deudas, entregas, nómina, equipo, importación de inventario, etiquetas, categorías (lista en `docs/FEEDBACK-ACCIONES-2026-12-22.md`).
- ⬜ «Publicar versión» no existe en el frontend del PC: confirmar dónde se hace.
- ⬜ «Compartir» no distingue cancelar la hoja de un fallo (hoy ambos salen como error).
- 👤 **Oír y ver** los tonos, el spinner y los avisos en un dispositivo real; ajustar espaciado de los botones convertidos.
- ⬜ Estado global «Sincronizando…» persistente (barra o chip) además del botón.

---

## 5. Producción, publicación y seguridad (del backlog vivo del 21-12)

**Publicar el PC**
- 👤 Ensayo del release 0.1.4 en un equipo de prueba (instalación limpia, actualización, vuelta atrás); crear etiqueta `rutas-pc-v0.1.4`, verificar `.exe`/`.sig`/`latest.json`, promover al canal `rutas-pc-estable` (**no** promover `rutas-pc-v0.1.2`).
- 👤 Probar una restauración real y activar «Backup con la app cerrada» + «Copia fuera del equipo».
- 👤 Instalar el PC en la distribuidora (`docs/INSTALACION-EN-TIENDA.md`).
- 👤 Confirmar que el Apps Script desplegado es el de `docs/drive-script/Codigo.gs` actual y que las dos claves funcionan por separado.
- ⬜ Firma Authenticode del instalador (SmartScreen, B-50).
- ⬜ Actualizador del celular (procedimiento manual escrito como mínimo).

**Seguridad y auditoría (B-xx del PC)**
- ⬜ B-01 roles admin/cajero · B-02/B-03 autorización y trazabilidad (el actor de auditoría lo declara el cliente) · B-14/15/16 autolock, throttle de login persistente, política por comando Tauri · B-39/40/41/42 CSP, capabilities, `--recover-access`, política de contraseñas, verificación de licencia en línea · B-27 contraseña de BD en `keyring`.
- ⬜ M1/M2/M3/M4/M6 (decisiones de dinero, ver §7).
- ⬜ Revisión de seguridad del cliente PC del relé y de lo nuevo con dinero (compra por cajas, ajustes, ediciones, fiados).
- ⬜ B-10: `npm audit`/`cargo audit` (2 vulnerabilidades de dependencias sin verificar).

**Calidad y deuda técnica**
- ⬜ B-19/B-20 límite y validación temprana del payload de jornada, panel de reconciliación · B-23/B-44 purga de `drive-inbox` y estado del escáner · B-24/B-25 pruebas de concurrencia y de `void_sale`/reportes con PostgreSQL real · B-28 `setup.bat` · B-33/34/35/36 accesibilidad de modales, memoizar `AppContext`, vitest con jsdom/cobertura, `:focus-visible` · B-37/38/52/53 dividir archivos monolíticos, `manualChunks`, eliminar `Stocktake` (backend en Rust incluido) · B-45/46/47/48/49/51/55 segundo transporte, rotación, acreedores por ID, pool, logs, metadatos, e2e.
- ⬜ **Tests de componentes:** el celular y el PC no tienen jsdom ni testing-library; varios arreglos de hoy solo se probaron con `renderToString` y funciones puras. Añadir infraestructura y pruebas de clic/teclado/estado.
- ⬜ Prueba frágil de tiempo «stock de 2000 productos» (ya con holgura tras V7): vigilar.
- ⬜ Documentos: regenerar PDF de manuales (desactualizados), actualizar `PRUEBA-PILOTO.md` tras la primera prueba real, auditar `DECISIONES_VENTAS.md`/`RIESGOS_VENTAS.md`/`REPORTES.md` (B-32), CHANGELOG/README/índice de docs.
- ⬜ Limpieza al cierre: worktrees, ramas fusionadas, carpetas `target-*`, logs sueltos (`m1-*.log`, `fb-*.txt`, `integ*-*.txt`…), `wt-pc-operacion` (carpeta vacía bloqueada), `wt-movil-ui` vieja.
- ⬜ Archivar ramas viejas: `v1-rutas-comerciales`, `recuperacion-ayer-v1`, `vmobile-rutas-comerciales-`.

---

## 6. Ideas nuevas (sugeridas por la sesión; no estaban en ningún backlog)

1. **Pantalla «Estado de sincronización»** en PC y celular: por canal (Drive/relé) cuántas jornadas/ventas se enviaron, cuántas llegaron, cuántas rechazadas y por qué, cuántos productos tiene el celular, hora del último inventario y la capacidad del PC. Responde la pregunta «¿está viajando todo?» sin leer código.
2. **Conciliación diaria automática:** el celular manda un resumen (n ventas, total, n devoluciones) y el PC compara con lo importado; si difiere, alerta visible en ambos.
3. **Registro de eventos de sincronización** (log legible, exportable) para soporte.
4. **Modo «ensayo» del PC:** importar una jornada sin aplicarla, mostrando qué cambiaría (stock, caja, comisión).
5. **Prueba de contrato en CI:** vectores compartidos celular↔PC en un solo repositorio de pruebas; cualquier cambio de formato falla antes de llegar a un vendedor.
6. **Versión mínima compatible:** el PC rechaza con mensaje claro (y el celular lo muestra) cuando el celular es demasiado viejo o demasiado nuevo, en lugar de comportamientos silenciosos.
7. **Telemetría local de rendimiento** (tiempos de venta, de sincronización) para detectar degradación antes de que el vendedor se queje.
8. **Panel de salud del relé** (mensajes pendientes por tipo, almacenamiento, consumo estimado de D1 por día) visible para el administrador.
9. **Asistente de primer día con un cliente real** (dar de alta, vincular, primera venta, primera sincronización) con comprobación paso a paso.
10. **QR para el código de vinculación** (hoy solo pegar) y huella visible en ambos lados como dato verificable.

---

## 7. Decisiones tuyas pendientes (👤)

- **M1** Venta anulada tras cerrar una liquidación: ¿se ajusta la comisión en la siguiente?
- **M2** Devoluciones de un período que superan sus ventas: ¿se arrastra el exceso?
- **M3** Persona inactiva sin ventas / ingreso y retiro con prorrateo por días.
- **M4** Sin roles, cualquiera con sesión ve y edita sueldos (hoy «PC solo del admin»).
- **M6** Al anular una compra, ¿restaurar el costo?
- **H-12** ¿Dos celulares del mismo vendedor? (hoy imposible por `device_id`).
- **R-04** ¿Agrupar jornadas con espera de 2 min? (por defecto, sí).
- **Panel del recorredor:** alcance.
- Mover el proyecto fuera de `Downloads` (Drive lo sincroniza y retuvo ~110 GB).
- Carpeta de datos huérfana `AppData\Local\Temp\cashflow-pg-ZqKfEf` (el Postgres ya está detenido): ¿la borro?

---

## 8. Orden recomendado de ejecución

1. **Cerrar el camión actual:** paso 3 → P0 → paso 2 (ya en cola); fusionar de a una.
2. **Lado PC de compatibilidad (puerta 0.1):** P1 · P2 · P3 en el orden del diseño; luego P4/P4b y P5. En paralelo, `pc-viaje` (H-03, H-05, H-06 UNIQUE, H-07, H-08).
3. **M5 / prueba cruzada de contrato** apenas P0 esté integrado; ampliarla con cada paso.
4. **Paso 5** (interfaz «Por proveedor»).
5. **Rendimiento del relé y del envío** (P3/P6 del relé, R-03/R-04/R-14), con revisión de seguridad antes de desplegar.
6. **Segunda pasada de feedback del PC** y corrección del barrido de UI.
7. **Verificación integrada completa del PC** (tsc, clippy `-D warnings`, vitest, suite Rust completa UNA vez) y verificación final del celular.
8. **Tu parte (👤):** probar en pantalla real y en Android real con `GUIA-PRUEBAS-MANUALES`, decidir M1-M6, firma del APK, desplegar relé.
9. **Cierre:** compilar el APK una vez, empujar sin `--force`, limpiar ramas/worktrees/target, regenerar manuales y CHANGELOG.

---

## 9. Estado de las ramas hoy (resumen; el detalle lo deja el agente de documentación en `MAPA-DE-RAMAS-2026-12-22.md`)

- **Celular** (`feat/movil-integracion`): M1-M4, capacidades, feedback (2 pasadas), stock V7, Fiados V8, barra lateral, WhatsApp, Informes, notificaciones, productos recibidos. Verificado: tsc `EXIT=0`, 108 archivos / 990 pruebas, `EXIT=0`. Sin push, sin APK.
- **PC** (`feat/pc-integracion`): arreglo de inventario, UI (letra + notificaciones), fiados (072/073), presentaciones (074 + ficha), feedback. Verificado antes del paso 2/3/P0: tsc `EXIT=0`, 74 archivos / 512 pruebas, `EXIT=0`. Sin push.
- **En curso:** P0 (`feat/pc-p0`), paso 2 (`feat/pc-compra-cajas`), paso 3 (`feat/pc-snapshot-cajas`), relé (`perf/rele-coalescer`), celular V9 (`feat/movil-perf2`), documentación.

---

## 10. Hallazgos de M5 (prueba cruzada celular↔PC, 23-12) — lado PC por hacer
Origen: `wt-pc-m5` (tests `cross_contract_phone.rs`, 9/9) y `wt-movil-m5`. El celular ya corrige lo suyo (safeText, dueDate, MAX_QUANTITY 10 000, storeId `TDA:`); el PC debe ser tolerante también, porque un APK anterior sigue en la calle.
| # | Sev. | Qué | Dónde (PC) | Defecto propuesto | Estado |
|---|---|---|---|---|---|
| D-01 | ALTA | Una nota con `<`/`>`/control en un fiado/edición/informe hace que el PC rechace el fiado y por arrastre la VENTA ENTERA («pagos no suman el total», `retryable:false`) | `fiados/import.rs:66`, `sale_edits/parse.rs:57`, `seller_reports/validate.rs:89`, `workday_import/mod.rs:975` | SANEAR el texto (sustituir `<`→`‹`, `>`→`›`, quitar control) en vez de rechazar; un texto libre nunca debe tumbar una venta | ⏳ agente `pc-hardening` tras pc-viaje |
| D-03 | ALTA | `dueDate` anterior a la fecha de la venta → rechaza el fiado y la venta | `fiados/import.rs:107-108` | Tolerar (guardar el fiado sin vencimiento y avisar en el registro de recepción); nunca rechazar la venta por la fecha de vencimiento | ⏳ ídem |
| D-02 | MEDIA | Cantidad máxima de informe: celular permitía 100 000, PC rechaza el informe entero sobre 10 000 | `seller_reports/validate.rs:20,184` | Ya alineado en el celular (10 000); el PC debería rechazar solo la LÍNEA con motivo, no el informe | ⏳ ídem |
| D-06 | MEDIA | Informe sobre una venta ya editada con la edición aún pendiente: el celular declara el total editado, el PC conoce el original → `mismatch` | `seller_reports/link.rs:84` | DECISIÓN POR DEFECTO: vincular si el total declarado coincide con el original O con el de cualquier edición del celular para esa venta (aplicada o pendiente) | ⏳ ídem |
| — | BAJA | Nota de rechazo de edición llega como «Rechazada por <usuario>: …» | `sale_edits/service.rs:221` | Quitar el nombre del administrador del texto que viaja al celular | ⬜ |
| — | BAJA | `closed_at` de la jornada = último evento + 1 min, no la hora real del cierre | celular `mobileWorkday` | Informativo | ⬜ |
- Riesgo de fusión: el celular quedó en SCHEMA_V10; cualquier otra rama del celular con su propia V10 debe renumerar.
- Falta probar: que una edición S7 se aplique con período abierto y que luego el informe sobre esa venta se vincule.

## 11. Seguimientos de movil-viaje (23-12)
- ⏳ **Prueba cruzada de LOTES:** el celular ahora parte días de >150 ventas en jornadas con sufijo `-pN` (export_id/shift.id; `invoice` con `-P2-`; visitas con el mismo `visit_id`; informes/devoluciones/entregas/ediciones en el último lote; abonos en el lote de su fiado). M5 NO lo cubría: comprobar con el PC real que importa los lotes, en cualquier orden de llegada, sin duplicar ni perder abonos/ediciones (nuevo `cross_contract_lotes`).
- ⬜ **PC nunca debe bajar `snapshot_seq`** (si restaura un respaldo, el celular ignoraría sus inventarios hasta superar el guardado): garantizarlo en el PC.
- ⬜ Botón para forzar la reaplicación de un inventario «viejo» por `snapshot_seq` (celular).
- ⬜ H-11 por relé: no hay forma de saber si el PC rechazó una jornada (solo Drive).
- ⬜ El envío al pasar a segundo plano es de mejor esfuerzo (Android puede matar la app): probar en celular real.

---

## 12. Peticiones del usuario del 2026-12-23 (NO EMPEZAR: solo anotadas; esperan la orden del usuario)

Texto del usuario, resumido fielmente. Cada ítem trae mi interpretación por defecto y las dudas abiertas.

### U-01 · «Nueva compra» también desde Inventario (mismo flujo, dos entradas)
- **Pedido:** la forma de meter inventario que hoy existe en Proveedores → «Nueva compra» debe poder hacerse TAMBIÉN desde Inventario. «Es lo mismo, pero en 2 ubicaciones a la vez.»
- **Por defecto:** un único componente/flujo (misma lógica, mismas validaciones, misma tabla de compras) con dos puntos de entrada. Nada de duplicar código ni de crear un segundo camino de ingreso de stock.
- **Duda:** desde Inventario el proveedor se elige primero (paso 1) y luego se cargan los productos; no habrá ingreso «suelto» sin proveedor por esta vía.

### U-02 · Con ese flujo, SOLO se pueden ingresar productos de ESE proveedor
- **Pedido:** al hacer una compra, solo deben poder agregarse los productos que pertenecen exactamente a ese proveedor. «Hoy ninguno está conectado»: no existe el vínculo producto↔proveedor.
- **Por defecto:** crear el vínculo producto↔proveedor (un producto puede tener 1 o varios proveedores; migración nueva, el siguiente número libre es **081**), con el costo de compra habitual por proveedor opcional. El selector de productos de «Nueva compra» se filtra por el proveedor elegido. Ver U-03 para llenar el vínculo por primera vez.
- **Dudas abiertas (decidir con el usuario):** (a) ¿un producto puede tener varios proveedores? (por defecto sí); (b) si el producto aún no tiene proveedor, ¿se puede vincular en el momento desde la compra? (por defecto sí, con un botón «agregar producto a este proveedor» que lo vincula); (c) las compras ya hechas no se tocan.
- **Riesgo:** toca dinero y stock (compras, costo promedio). Pruebas de integración exhaustivas y NO cambiar compras históricas.

### U-03 · Forma sencilla de «inyectar» proveedores la primera vez
- **Pedido:** una manera simple de cargar los proveedores (y sus productos) por primera vez.
- **Por defecto:** (1) importar proveedores desde una lista pegada o un CSV (nombre, teléfono opcional); (2) en la ficha del proveedor, «asignar productos» con selección múltiple y búsqueda, y un asistente de primera vez que ofrezca vincular por lotes (por categoría o por marca); (3) vista previa antes de aplicar y resultado visible (cuántos proveedores y vínculos se crearon/omitieron). Idempotente: repetir la importación no duplica.
- **Duda:** formato exacto del CSV. Por defecto columnas `proveedor,telefono,producto_codigo`.

### U-04 · Presentaciones: el «código para el celular» se vuelve automático e incremental
- **Pedido (textual):** en la presentación hoy aparece «Código para el celular — Opcional — Sin código solo existe en el PC; el celular no la vende». «Ponlo incremental, no molestes con eso.»
- **Por defecto:** quitar el campo manual y la explicación; cada presentación recibe un código automático e incremental (secuencia propia, sin colisiones con los códigos del catálogo ni con los que ya existen). Los códigos ya puestos a mano se respetan. Lo único que el usuario decide por presentación es si se vende por cajas (`for_sale`) o no.
- **Impacto en el contrato:** el snapshot hacia el celular solo ofrece presentaciones con `for_sale` (paso 3 de presentaciones). Si el código deja de ser opcional, todas las presentaciones `for_sale` viajan al celular. Revisar `CONTRATO-VIAJE-INTEGRIDAD.md` y las pruebas cruzadas de presentaciones; el celular debe seguir aceptando inventario sin ese campo (APK anteriores).

### U-05 · «El celular SIEMPRE va a poder vender de a media unidad»
- **Pedido:** el celular siempre puede vender media unidad, sin depender de ninguna opción.
- **Por defecto (a confirmar):** la presentación «media» (½ de la unidad de venta) queda siempre disponible en el celular, no es una opción que se apague. Hoy el stock se guarda en unidades enteras y la presentación define «cuántas unidades»; NO se cambia a decimales sin decidirlo.
- **DUDA IMPORTANTE (necesito respuesta antes de implementar):** ¿«media unidad» es (a) media caja (una presentación de N/2 unidades), o (b) medio producto suelto (0,5 de una unidad, p. ej. media galleta)? La opción (b) obliga a que el stock y las ventas admitan fracciones: cambia migraciones, contrato JSON, cálculo de nómina, IVA e inventario. No empezar hasta que el usuario lo diga.

### U-06 · Pregunta contestada: la versión desktop abierta
- La carpeta del usuario (`CashFlow-POS-ayer`) está en la rama `desktop-dulceria` (2d0f148), que NO tiene el panel de Fiados: toda la sección Fiados (pantalla `Fiados`, servicio, migración 072 en adelante) está solo en `feat/pc-integracion`. Para verlo hay que ejecutar esa rama. Ojo con la base de datos: las migraciones 072 a 080 se aplican sobre la base que use esa ejecución. Hacer respaldo antes si es la base real. Tarea de apoyo: documentar en `GUIA-PRUEBAS-MANUALES` cómo arrancar la integración contra una base de prueba.

### Orden sugerido cuando el usuario diga «empieza»
1. Resolver las dudas de U-05 y U-02 (a)-(b) con el usuario.
2. U-04 (rápido, de interfaz y de código automático; sin dinero).
3. U-02 + U-03 (vínculo producto↔proveedor, migración 081, importación, filtro en «Nueva compra»).
4. U-01 (segunda entrada desde Inventario, reutilizando el flujo ya filtrado).
5. U-05 según la respuesta.

---

## 13. Inventario del celular: «stock bajo / agotado» y cómo se lista (pedido del usuario 2026-12-23; NO EMPEZAR)

**Lo que revisé hoy (solo lectura, rama `feat/movil-integracion`):**
- `src/components/inventory/StockSummaryCards.tsx`: las tarjetas «Stock bajo» y «Agotado» solo muestran un NÚMERO y la palabra «variantes». No se pueden pulsar, así que el vendedor no sabe cuáles productos son.
- `src/pages/Inventory/Inventory.tsx` (~línea 520-560): la lista es de productos, pero al expandir cada uno muestra TARJETAS DE VARIANTE: título «Variante única» (cuando no hay atributos), precio, y «Stock: N · Mínimo: M», más SKU/EAN. La página YA tiene un filtro de stock (`filterStock`) y la lista `lowStock`; no se conectan a las tarjetas.

### I-01 · Las tarjetas «Stock bajo» y «Agotado» se pueden pulsar y muestran cuáles son
- Al tocar la tarjeta se abre/filtra la lista con exactamente esos productos (stock bajo = por debajo de su mínimo y mayor que 0; agotado = 0 o menos), con su nombre, cuánto queda y su precio. Volver/«Quitar filtro» deja la lista completa; la tarjeta activa se ve marcada.
- Por defecto: reutilizar `filterStock` y `lowStock` que ya existen; que el contador de la tarjeta cuente PRODUCTOS (hoy cuenta variantes) y que coincida con lo que lista. Si el producto tiene varias variantes (sabores/tallas), se muestra el producto con las variantes que están bajas o agotadas.
- Aceptación: contador = filas de la lista; tocar y volver no pierde la búsqueda; con 0 productos en la categoría muestra un mensaje claro, no una lista vacía; hay animación o sonido de confirmación al tocar (regla de feedback).

### I-02 · Listar el inventario por PRODUCTO, no por variante
- Hoy el vendedor ve «Variante única · Stock: 0 · Mínimo: 5 · $valor»: ese texto no le sirve. El «Mínimo» es dato interno y «Variante única» es ruido.
- Por defecto: una fila por producto con nombre, existencias en unidades (y en cajas si tiene presentación vendible: «3 cajas + 4 unidades»), precio de venta y una etiqueta clara (Agotado / Poco / Disponible). Sin «Variante única», sin «Mínimo», sin SKU/EAN en la vista del vendedor.
- Solo si el producto tiene VARIAS variantes reales (con atributos: sabor, talla…) se despliega por variante, mostrando su atributo como título (nunca «Variante única»).
- Con el celular de vendedor se ocultan costos y valor del inventario (ya existe `showFinancialValues`); se mantiene.
- Pruebas: producto con 1 variante sin atributos, con 3 variantes con atributos, con presentación por cajas, agotado y con stock negativo (mostrar «Agotado», no el número negativo).

### I-03 · Preguntas abiertas (decidir con el usuario, por defecto entre paréntesis)
1. ¿Qué es «Stock bajo» para el vendedor? (usar el mínimo de cada producto que ya viaja en el inventario, aunque no se muestre).
2. ¿Ordenar la lista abriendo primero lo agotado/bajo? (sí cuando hay filtro activo; si no, por nombre).
3. ¿El vendedor puede vender un producto agotado? (no se cambia; solo se muestra el estado).

**Tocar:** solo frontend del celular (`StockSummaryCards.tsx`, `Inventory.tsx`, utilidades puras con pruebas). Sin Rust, sin migración, sin cambio de contrato JSON. Se puede hacer junto con U-04/U-05 de §12 (también tocan cómo se muestran cajas y unidades).

---

## 14. Peticiones del usuario del 2026-12-23 (tarde) (NO EMPEZAR: el usuario pidió solo anotarlas)

### F-01 · Fusionar «Deudas» y «Fiados» en una sola página de la barra lateral («hazlo bien»)
- **Pedido:** una única entrada del navbar para las dos cosas. Puede llevar una barra pequeña de pestañas arriba, y se le puede poner un nombre distinto.
- **Hoy (revisado, solo lectura):** son dos páginas separadas: `src/pages/Debts/Debts.tsx` («Deudas», lo que el negocio debe) y `src/pages/Fiados/Fiados.tsx` («Fiados», lo que deben los clientes). Rutas `/debts` y `/fiados` en `routes/AppRouter.tsx`; también aparecen en `utils/shortcuts.ts`, en `tour/tours.ts` y en `training/content.ts`. Son dos sentidos opuestos del dinero: conviene que la página lo deje clarísimo.
- **Propuesta por defecto (a confirmar nombre):** una página llamada **«Cuentas»**, con una barra de pestañas arriba: **«Por cobrar (Fiados)»** y **«Por pagar (Deudas)»**. Cada pestaña conserva su contenido y filtros tal cual. Arriba, un resumen con los dos totales (me deben / debo). Nombres alternativos a elegir: «Cobros y pagos», «Cuentas por cobrar y pagar», «Créditos».
- **Hacerlo bien significa:** (1) las rutas viejas `/debts` y `/fiados` siguen funcionando y redirigen a la pestaña correcta, con sus parámetros (enlaces desde Proveedores, Clientes, notificaciones y atajos no se rompen); (2) la pestaña elegida se recuerda; (3) el contador/aviso del navbar suma o separa los pendientes sin perder el rojo de lo vencido; (4) actualizar atajos, tour y capacitación (y su texto); (5) permisos intactos: quien hoy solo ve una, sigue viendo solo esa; (6) sin cambiar lógica de dinero ni Rust; (7) pruebas de render de las dos pestañas, de las redirecciones y del cambio de pestaña; (8) feedback visible al cambiar de pestaña y en cada botón.
- **Dudas:** el nombre final de la página y cuál pestaña se abre por defecto (por defecto «Por cobrar», que es la que más se usa a diario).

### F-02 · «Entrada por proveedor»: poder QUITAR un producto agregado por error
- **Pedido:** si se mete un producto por error no se puede eliminar; hoy la única forma es dejar la cantidad en 0. «Es una tontería.»
- **Hoy:** en la tabla «Productos de la compra» la columna Acciones no ofrece quitar la fila. (El formulario está en Proveedores → Nueva compra / Inventario → Entrada por proveedor, ver §12 U-01.)
- **Por defecto:** botón ✕ «Quitar» en cada fila de la compra, con feedback visible (animación o sonido). Quitar una fila es solo local, antes de registrar la compra: no toca stock ni deudas hasta confirmar. Si la fila ya tiene cantidad o costo escritos, pedir confirmación breve; si está en 0, quitar directo. Un producto quitado vuelve a poder agregarse con «Agregar otro producto…». La fila quitada no cuenta en el total ni en la validación del botón de registrar. Deshacer el último quitado (opcional).
- **Pruebas:** quitar fila vacía, quitar fila con datos (confirmación), total recalculado, registrar sin la fila quitada no envía ese producto, volver a agregarlo.
- Va junto con §12 U-01/U-02, porque es el mismo formulario.

### F-03 · Simulación de uso con agentes de diseño/QoE (calidad de la experiencia) por rol
- **Pedido:** poner agentes con un enfoque de **diseño y QoE (Quality of Experience, UI/UX)** a revisar la lógica que tenemos, actuando como usuarios del sistema. **No necesitan usar el software**: simulan con **JSON** los datos y el flujo, y a partir de eso dicen **qué features tenemos, qué aspecto falta, y qué cosas triviales molestan**.
- **2 agentes, uno por rol:**
  1. **Agente ADMINISTRADOR (lado PC):** compras a proveedores, inventario, deudas y fiados, nómina y liquidaciones, ediciones y devoluciones por decidir, estado de sincronización, reportes, cierre del día.
  2. **Agente TRABAJADOR y ENTREGADOR (lado celular):** la ruta, visitas, vender, cobrar o fiar, devoluciones y arrepentimientos, editar una venta, sincronizar y ver si «se envió», inventario del celular, entregas del recorredor.
- **Escenario común (dimensionar con datos reales de carga):** **5 trabajadores, 1 semana (7 días), cada trabajador visita ~50 negocios por día** = ~250 visitas/día, ~1.750 visitas y varias miles de ventas en la semana. Incluye: ventas contado, fiado y mixtas, abonos, ediciones, devoluciones, una venta fuera de orden, jornadas partidas en lotes de 150, un día sin internet, cambio de inventario a mitad de día.
- **Qué debe entregar cada agente (por escrito, sin tocar el código):**
  - El **JSON simulado** de la semana (datos generados, coherentes y con casos incómodos), guardado en una carpeta de simulación.
  - Un **recorrido paso a paso** de un día típico de su rol: qué hace, qué ve, cuántos toques/pasos necesita, dónde duda, dónde no sabe si algo «se hizo o no».
  - Lista de **features que ya existen y sirven**, **features que faltan** y **fricciones triviales** (textos confusos, datos sin valor para ese rol, pasos de más, falta de feedback, falta de búsqueda/filtros, listas que no escalan a 50 negocios al día).
  - **Priorización** (impacto en dinero / tiempo del vendedor / errores evitados) y propuestas concretas, que entran después como ítems del backlog.
- **Reglas del agente:** solo lectura del código (puede leer para entender la lógica); no ejecuta la app; no toca bases reales; no commits; entrega un informe en español con rutas de los archivos.
- **Por defecto:** lanzarlos en paralelo y de solo lectura (no usan el camión de Rust); correr al final de lo que el usuario priorice, para que evalúen la versión ya integrada (`feat/pc-integracion` y `feat/movil-integracion`).
- **Relación con otros ítems:** los hallazgos probablemente se sumen a §13 (inventario del celular) y a §6 (ideas nuevas).

### Orden sugerido cuando el usuario diga «empieza» (junto con §12 y §13)
1. F-02 (quitar fila) + §12 U-01/U-02/U-03 en el mismo formulario de compra.
2. F-01 (Cuentas) en cuanto se elija el nombre.
3. §13 inventario del celular.
4. F-03 (los dos agentes de simulación) sobre la versión integrada, y volcar sus hallazgos al backlog.

---

## 15. Inventario: revisar «inactivo» y proponer funciones nuevas (pedido del usuario 2026-12-23; NO EMPEZAR)

- **Pedido:** «que proponga algunas features en inventario; tenemos inactivo actualmente, pero no sé qué tan bien funciona».
- **Hoy (revisado, solo lectura):** «inactivo» es la marca `is_active` en el producto y en cada variante (`inventory/dto.rs`; formularios `ProductForm.tsx` y `VariantForm.tsx`). La pantalla de Inventario filtra por ella (`filterActive`, por defecto «activos») y el celular tiene un filtro propio de variantes activas/inactivas. Existe además un módulo de conteo físico (`stocktake`). NO está comprobado: qué pasa con las ventas, compras, presentaciones y el inventario que viaja al celular cuando un producto o variante se desactiva.
- **I-04 · Auditoría de «inactivo» (agente de solo lectura primero):** responder con pruebas y lectura de código: ¿un producto inactivo viaja al celular? ¿se puede vender o comprar? ¿sus presentaciones siguen vendiéndose? ¿cuenta en el valor del inventario, el stock bajo y los reportes? ¿se puede reactivar sin perder historial? ¿qué ve el vendedor? Entrega: lista de fallos y casos raros, con prioridad.
- **I-05 · Propuesta de funciones de inventario (el agente propone, el usuario prioriza).** Ideas semilla, a validar contra el código y el uso real:
  1. Motivo al desactivar («descontinuado», «sin proveedor», «temporada») y fecha, con la opción de reactivar desde un solo botón.
  2. Sugerencia de «desactivar» para productos sin ventas en N días (con lista y confirmación; nunca automático).
  3. Reabastecimiento sugerido por proveedor: lo que está bajo el mínimo agrupado por proveedor, listo para convertirse en «Nueva compra» (une con U-01 a U-03).
  4. Rotación y «dormidos»: qué se vende más y qué lleva meses parado, con capital inmovilizado.
  5. Conteo físico guiado desde el celular o el PC con diferencias y ajuste con motivo (apoyado en `stocktake`).
  6. Mermas, daños y vencimientos con motivo y fecha de caducidad opcional (alerta de lo que vence pronto).
  7. Historial de movimientos por producto (compras, ventas, ajustes, devoluciones) en una línea de tiempo.
  8. Etiquetas e impresión de códigos de barras/QR; búsqueda por código con la cámara en el celular.
  9. Edición masiva (categoría, precio, mínimo, proveedor, activo/inactivo) con vista previa y deshacer.
  10. Mínimo sugerido a partir de las ventas reales (promedio diario × días de reposición).
- **Salida esperada del agente:** informe con lo que ya funciona, lo que está roto o confuso, y las funciones propuestas con impacto, esfuerzo y riesgo, listo para volverlas ítems.

---

## 16. DECISIÓN del usuario sobre U-05 (2026-12-23) y ARRANQUE del desarrollo

- **U-05 resuelto:** «media unidad» = **medio producto**, cantidades fraccionarias. Se habilita **al crear la variante con una casilla llamada «Caja»**; solo esas variantes pueden venderse con cantidades como 0,5 o 0,125 («...»). **El vendedor escribe el número** y el precio de la línea es **proporcional** a lo que escribe. Nada más que hacer por el usuario.
- **Diseño primero** (toca stock, JSON, nómina, IVA, devoluciones, ediciones, fiados): `DISENO-VENTA-FRACCIONADA-2026-12-23.md` → luego pasos de implementación con la capacidad `fractionalSales`.
- **Orden de arranque (el usuario autorizó los agentes y que el coordinador gestione la carga):** ola 1 = diseño U-05, F-01 Cuentas, I-01/I-02 inventario del celular, I-04/I-05 auditoría y propuestas de inventario, U-02/U-03 proveedor↔producto (081). Después U-04, U-01/F-02, F-03 (2 agentes de simulación), implementación de U-05, y el resto de BACKLOG-ESTIMADO-2026-12-23.md.

---

## 17. Hallazgos de la auditoría de «inactivo» (AUDITORIA-INVENTARIO-INACTIVO-2026-12-23.md; verificado F1 por el coordinador)

Lo básico funciona (inactivo no se vende en el PC, no se compra, no viaja al celular; reactivar es seguro). A corregir, por prioridad:
- **INV-01 (ALTO, F1):** una venta de un producto ya desactivado, hecha desde un celular con inventario viejo, se importa sin aviso (la consulta de variante en `sales/workday_import/mod.rs` no mira `is_active`; el snapshot sí). Aceptar la venta es correcto (ya ocurrió); lo que falta es AVISAR («se vendió un producto inactivo») y que el faltante sea visible: Faltantes y Alertas hoy solo miran activos (`shortages.rs`), así que el stock negativo queda invisible. Por defecto: aceptar con advertencia en la jornada + incluir inactivos con stock ≤ 0 en Faltantes.
- **INV-02 (ALTO, F2):** el stock de inactivos no cuenta en valor del inventario, dormidos, conteo ni alertas: el capital inmovilizado no se ve. Por defecto: panel «Inactivos con stock» con cantidad y valor, y totales que lo separen.
- **INV-03 (MEDIO, F3):** apagar el producto no apaga sus variantes; el listado marca «Agotado/Bajo mínimo» en productos inactivos (`inventory/repository.rs`); un producto activo con todas las variantes inactivas queda en «Activos» sin poder venderse. Por defecto: apagar el producto apaga sus variantes (con confirmación y reversible), y un producto sin variantes activas se marca «sin variantes activas».
- **INV-04 (MEDIO):** desactivar sin motivo, fecha ni autor y sin confirmación; la auditoría guarda `actor = None`; `deactivate_product` existe y ninguna pantalla lo usa. Por defecto: motivo (lista corta + libre), fecha, autor y confirmación; botón de reactivar.
- **INV-05 (BAJO/MEDIO):** códigos de barras/SKU de inactivos siguen reservados; la importación por Excel agrega variantes activas a un producto inactivo; recibir una compra pendiente no valida activo; combos sugeridos podrían incluir inactivos (sin verificar); carrito abierto en el celular al desaparecer un producto (sin verificar).
- **Dependencia:** `stock`, `counted_stock` y `quantity` son enteros y la venta fraccionada (U-05) los toca: conteo guiado, mermas, mínimo sugerido y edición masiva esperan al diseño U-05.
- **Orden propuesto por el auditor:** coherencia de «inactivo» (INV-01..04) → salud del catálogo → mínimo sugerido y reabastecimiento por proveedor (tras 081) → dormidos → conteo guiado (tras I-01/I-02) → historial por producto → mermas/vencimientos → cuadre de camioneta → edición masiva → etiquetas.
- **Decisiones del dueño (👤):** ¿apagar un producto apaga siempre sus variantes? ¿se acepta con aviso la venta de algo desactivado que llega de un celular viejo (por defecto sí)? ¿se reutilizan los códigos de los inactivos? ¿los vencimientos importan (alerta por fecha vs lotes)? ¿el conteo se hace en PC, celular o ambos?

---

## 18. Venta fraccionada U-05: DISEÑO TERMINADO y plan de ejecución (ver DISENO-VENTA-FRACCIONADA-2026-12-23.md §8 y §11)

Pasos F-0…F-13 en olas A–E. Decisiones de §10 aceptadas (§11 del diseño). Migraciones: 082 (F-3), 083 (F-13). Orden: **A** = F-0+F-1+F-2 (vectores compartidos y núcleo numérico PC/celular) → **B** = F-3→F-4 (PC) ‖ F-5 (celular V11) → **C** = F-6 (PC importación) ‖ F-10 (celular lógica de venta) → **D** = F-7 ‖ F-8 ‖ F-9 ‖ F-11 → **E** = F-12 (prueba cruzada y docs) → F-13 (activación `fractionalSales=1`). Estimación ~17 h de agente (≈ 8-10 h de reloj con paralelismo y camión único).

---

## 19. Hallazgos QoE del trabajador y entregador (QOE-TRABAJADOR-ENTREGADOR-2026-12-23.md; simulación en simulacion-qoe\trabajador; verificados por el coordinador: parseInt y ausencia de «repetir»)

Simulación: 5 trabajadores + 1 entregador, 1 semana, 1.625 visitas, 1.509 ventas (~$160 M), 183 abonos, 68 ediciones, 76 devoluciones, 34 arrepentimientos; un día sin internet, cambio de ruta, feria de 170 ventas en lotes 150+20, cambio de inventario a mitad de día. Costo estimado (modelo, supuestos míos, NO mediciones): ~16 toques y ~41 s por visita → ~880 toques y ~37 min de pantalla pura para 50 negocios (55-75 min con dudas).
- **QOE-05 (PRIMERO, antes de F-11 de la venta fraccionada):** la cantidad del carrito es un campo numérico entero (`Sales.tsx:1036`, `parseInt(e.target.value || '1', 10)`): escribir 0,5 cobraría 1. Teclado y campo de cantidad deben rehacerse (con `inputMode="decimal"`, chips ½ ¼ ⅛) junto con el núcleo numérico F-2.
- **QOE-02:** al llegar a una tienda no se ve que debe plata; el abono pasa por Inicio → Fiados, sin buscador y con un formulario por fiado. Mostrar la deuda del negocio y permitir abonar desde ahí.
- **QOE-01:** «repetir el último pedido de este negocio» (no existe).
- **QOE-04:** resumen del día para el vendedor y marca de «enviada» por cada venta.
- **QOE-03:** orden de ruta y «siguiente negocio».
- Otros: «Ya salí» sin venta pierde el motivo (solo se registra por el formulario largo de Informes); el arrepentimiento no devuelve stock hasta que el PC valida; faltan vuelto, modo de ahorro de batería, letra grande.
- **QOE-10 (entregador, L, cambia el contrato con el PC):** el entregador no ve qué lleva cada pedido (`agenda.json` no trae renglones), ni la carga total del camión, ni el orden de ruta, ni puede registrar una entrega parcial.
- **Orden propuesto:** QOE-05 con la venta fraccionada → QOE-02 → QOE-01 → QOE-04 → QOE-03 → QOE-10 (aparte). Los QOE-06…09, 11…14 están en el informe.

---

## 20. Hallazgos QoE del administrador (QOE-ADMIN-2026-12-23.md; simulación en simulacion-qoe\admin; 36 jornadas WorkdayExport, 1.750 visitas, 1.641 ventas ≈ $312 M, 28 % fiado)

Verificados por el coordinador: (a) la caja que manda el celular (`cash`: apertura, esperado, contado, notas) se valida en el PC (`workday_import/schema.rs`) pero NINGUNA pantalla la muestra: un faltante de caja es invisible; (b) `Cuentas.tsx` no avisa del corte de 2.000 fiados (`Fiados.tsx` sí): los totales «Me deben»/«Vencido» pueden quedar subestimados en silencio.
- **P0 (dinero/errores):** ADM «cuadre de caja» (mostrar apertura/esperado/contado/diferencia por jornada y alertar faltantes, p. ej. el faltante simulado de $480.000 de V005); **avisos completos antes de «Cerrar liquidación»** (ediciones en revisión, informes de devolución por validar, diferencia de caja); **totales de Cuentas exactos** (sumar en el servidor, no sobre una lista truncada) y aviso de corte; **fiado como columna** en Ventas por día, Cierre semanal y Equipo («Vendido» y «Cómo pagaron» hoy no suman lo mismo y no se explica).
- **P1:** resolver ediciones, ventas por resolver e informes en lote y con filtro por vendedor (14 ediciones ≈ 35 clics); abono por CLIENTE además de por fiado; historial de ventas con filtros por vendedor y por fiado y paginación mayor (20 por página ≈ 83 páginas/semana); buscador en las facturas del día; anticipos y descuentos en nómina.
- **Lo que ya sirve (verificado):** importación automática cada 30 s, cuadrícula de recepción, semáforo de sincronización, Faltantes, compras con deuda pendiente, tarjeta «antes → ahora» de edición, cierre semanal y nómina con ajuste por edición.
- **Decisiones del dueño (👤), 5 pendientes en el informe:** entre ellas, ¿se paga comisión sobre fiado no cobrado? ADM-01…ADM-22 con impacto y esfuerzo en `QOE-ADMIN-2026-12-23.md`.
- **A confirmar:** 50 visitas/día con una venta por visita da ~1.650 ventas/semana (el agente inventó un día de plaza con 3-5 facturas por tienda para forzar lotes de 150); confirmar el volumen real. Los JSON simulados no incluyen sobre firmado ni `route.stops`: pueden necesitar ajustes para cargarlos por «Herramientas manuales».
