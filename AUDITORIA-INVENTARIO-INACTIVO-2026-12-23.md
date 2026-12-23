# Auditoría de «inactivo» en inventario (I-04) y propuesta de funciones (I-05) — 2026-12-23

Solo lectura. Código leído: `wt-pc-integracion` (`src`, `src-tauri/src`, `migrations`) y `wt-movil-integracion` (`src`, `src-tauri/src`). **No se compiló, no se ejecutó la app ni las pruebas**: todo lo de abajo sale de leer el código (archivo:línea). Lo que no pude comprobar leyendo está marcado «no verificado».

---

## 0. Resumen ejecutivo

**Veredicto de I-04:** «inactivo» funciona bien en lo básico y mal en los bordes. Lo bueno: un producto o variante inactivo **no se puede vender en el PC, no se puede comprar, no viaja al celular, no sale en reposición ni en búsquedas**, y **reactivar no pierde nada** (solo cambia el interruptor; conserva id, precios, costo, stock, presentaciones, vínculos con proveedor e historial). Lo malo: es **solo una marca** — no tiene motivo, fecha, ni quién; no avisa del stock que queda; no baja de producto a variantes; y el stock de lo inactivo **desaparece de todos los números** (valor del inventario, stock bajo, faltantes, conteo físico, dormidos).

**Los 5 hallazgos que más importan:**
1. **(Alta) Un celular con inventario viejo SÍ puede vender un producto ya desactivado, y el PC lo acepta sin avisar** (`sales/workday_import/mod.rs:1585-1630`, no mira `is_active`). El stock baja y puede quedar **negativo e invisible** (faltantes y alertas solo miran activos).
2. **(Alta) Capital inmovilizado invisible:** el stock de lo inactivo no cuenta en valor del inventario, en dormidos ni en conteo; nadie lo ve salvo en la hoja «INACTIVOS» del Excel exportado.
3. **(Media-Alta) Producto ↔ variante incoherentes:** apagar el producto no apaga sus variantes (siguen «Activo» en el detalle), y el listado muestra «Agotado / Bajo mínimo» en productos inactivos.
4. **(Media) Sin motivo, fecha ni autor** de la desactivación (el evento de auditoría del producto sale con `actor = None`), sin confirmación y sin advertencias (stock, compras pendientes, vínculos).
5. **(Media) Códigos y nombres de inactivos siguen reservados:** no se puede reusar su código de barras/SKU, y la importación por Excel agrega variantes **activas** a un producto **inactivo** (quedan invisibles).

**Veredicto de I-05:** el código ya trae mucho de lo que pediste (kardex, motivos de merma, conteo físico en backend, etiquetas con código de barras, reabastecimiento con cobertura en días, productos sin rotación, plazos de proveedor). Lo que falta es sobre todo **conectar y exponer**. Orden propuesto: **(0)** arreglar la coherencia de «inactivo» → **(1)** motivo/fecha + advertencias + panel «inactivos con stock» → **(2)** mínimo sugerido + reabastecimiento por proveedor (tras 081) → **(3)** dormidos/rotación → **(4)** conteo guiado (tras I-01/I-02) → **(5)** historial por producto → **(6)** mermas/vencimientos → **(7)** edición masiva → **(8)** etiquetas. Detalle y esfuerzos en §3–§4.

**Advertencia de dependencia (importante):** `product_variants.stock`, `stocktake_lines.counted_stock`, `inventory_movements.quantity` y `sale_items.quantity` son **enteros** (`migrations/002_products.sql`, `003_inventory_movements.sql`, `009_stocktake.sql`; `sales/repository.rs:222-224`). La venta fraccionada «Caja» (U-05) toca justo eso. Todo lo que cuente, ajuste o mida stock (conteo, mermas, mínimo sugerido, edición masiva) debe esperar el diseño U-05 o definirse junto con él.

---

## 1. Cómo funciona hoy «inactivo»

- **Dónde vive:** columna `is_active` en `products` y en `product_variants` (`migrations/002_products.sql:15,54`), también en categorías y presentaciones. No existe borrado de productos/variantes (no hay `DELETE FROM products|product_variants` en `src-tauri/src`): desactivar es la única forma de «quitar».
- **Cómo se cambia:** interruptor «Estado» en `ProductForm.tsx:136-146` y `VariantForm.tsx:338-347` (solo al editar) → `UPDATE ... is_active = COALESCE($9, is_active)` (`inventory/repository.rs:415`; variante `:724`). Existe además `deactivate_product` (`inventory/service.rs:141-155`, `handlers.rs:127`, `inventory.service.ts:44`) pero **ninguna pantalla lo usa**.
- **Regla de «activo real»:** casi todas las consultas exigen `variante.is_active AND producto.is_active` (p. ej. `inventory/repository.rs:72-86`, CTE `ACTIVE_INVENTORY_VARIANTS_CTE`).
- **Listado:** `Inventory.tsx:83` (`filterActive`, por defecto `'active'`) → `is_active` del **producto** (`:175`); el backend acepta además `variant_is_active` (`repository.rs:248-252`) pero la pantalla del PC no lo ofrece (el celular administrador sí, `wt-movil-integracion/src/pages/Inventory/Inventory.tsx:86,176,421`).

---

## 2. Respuestas con evidencia

| Pregunta | Respuesta | Evidencia |
|---|---|---|
| ¿Un inactivo viaja al celular? | **No** (producto ni variante ni sus presentaciones), a partir del siguiente inventario publicado. | `sales/workday_import/snapshot.rs:154` (`v.is_active AND p.is_active`) y `:166` (presentaciones: `pr.is_active AND pr.for_sale AND v.is_active AND p.is_active`). |
| ¿Qué ve el vendedor? | Al recibir el nuevo inventario, el producto **desaparece** del selector de venta. Sigue guardado en su tabla `products` (mismo id) para poder cerrar la jornada y reaparece si se reactiva. No hay aviso de por qué se fue. | `mobileDb.ts:646-648` (`in_snapshot`), `:711-714` (solo vendibles los del último inventario), `:708` (comentario: «hacen falta sus códigos al cerrar la jornada»), upsert por código `:1668-1675`. |
| ¿Se puede vender en el PC? | **No.** | `sales/repository.rs:167-197` → `VariantUnavailable` («La variante no está disponible para la venta», `sales/service.rs:71`). Escáner y búsqueda también excluyen: `inventory/repository.rs:503, 549`. (Nota: el PC no tiene pantalla de venta; `create_sale` solo existe como comando, `sales.service.ts:12`.) |
| ¿Se puede vender desde un celular desactualizado? | **Sí, y el PC lo importa.** `resolve_target` busca por código/SKU/id **sin filtrar activos** (también presentaciones, incluso `is_active=false` o `for_sale=false`). El stock baja. | `workday_import/mod.rs:1585-1630`; bloqueo de variantes `:948-958` solo lee `id, cost`. |
| ¿Se puede comprar a proveedor? | **No** registrar la compra, con mensaje claro; tampoco aparece en el buscador de compra. Las listas de compra lo rechazan con un mensaje genérico. **Recibir** una compra ya hecha **no** valida activo. | `suppliers/supplier_purchases.rs:765-769`, `:482, :547`; `purchase_lists.rs:719-727`; `receive.rs` sin chequeo (no hay `is_active` en el archivo). |
| ¿Se puede devolver / anular / editar una venta que lo contiene? | **Sí, y es lo correcto** (historial intacto, stock se repone). La edición de venta (llega del celular) tampoco valida activo: se podría **agregar** un inactivo en una edición. | Devoluciones: `returns/repository.rs:163, 588` (solo bloquean filas). Anulación: `sales/repository.rs:611-628`. Edición: `sales/sale_edits/apply.rs:355-377` (sin `is_active`). |
| ¿Sus presentaciones se siguen vendiendo? | **En el PC/catálogo no** (el snapshot las filtra por la variante/producto). **Desde un celular viejo sí** (ver arriba). Desactivar la variante **no** desactiva sus presentaciones (quedan `is_active` propias). Crear presentaciones en variante inactiva está bloqueado. | `snapshot.rs:166`; `presentations/service.rs:60-64`; `presentations/repository.rs:172`. Compra por presentación valida la propia: `supplier_purchases.rs:796`. |
| ¿Cuenta en valor del inventario? | **No** (ni stock, ni costo, ni precio potencial). | `inventory/repository.rs:72-86, 1153-1170`. |
| ¿Cuenta en stock bajo / alertas / faltantes / reabastecimiento? | **No.** Un inactivo con stock negativo **no aparece** en Faltantes. | `inventory/repository.rs:1144-1146`; `reports/repository.rs:1034, 1057-1062` (alertas por CTE activa); `suppliers/shortages.rs:201`; `suppliers/restock.rs:397-400`. |
| ¿Cuenta en reportes de ventas históricos? | Los reportes de ventas leen `sale_items` sin filtrar activo (lo inferí del grep: los únicos `is_active` de `reports/` son el CTE y «dormidos»; **no verificado reporte por reporte**). **Dormidos/sin rotación** excluye inactivos. | `reports/repository.rs:788-789`. |
| ¿Cuenta en el conteo físico? | **No** (nace solo de activos). Y el conteo **no tiene pantalla en el PC** (`/stocktake` redirige a `/inventory`); sí hay página en el celular administrador. | `stocktake/repository.rs:66-79`; `wt-pc-integracion/src/routes/AppRouter.tsx:59`; `wt-movil-integracion/src/pages/Stocktake/Stocktake.tsx`. |
| ¿Qué pasa con el stock que tenía? | **Se queda tal cual**, sin movimiento ni aviso. Se puede ajustar/mover (kardex) estando inactivo (`inventory/service.rs:575-583` no valida activo): sirve para liquidarlo. Pero no entra en ningún total (ver arriba) salvo el listado por producto, que **sí suma** variantes inactivas (`repository.rs:1193`). | — |
| ¿Reactivar conserva historial y precios? | **Sí.** Es un `UPDATE` de una columna; id, precio, costo, stock, presentaciones, vínculos y ventas pasadas no se tocan. El celular lo recupera por el mismo código. Faltan: aviso de «lleva N días inactivo: revisa precio/costo» y reactivar variantes del producto de un solo clic. | `repository.rs:408-430`; `mobileDb.ts:1668-1675`. |
| ¿Hay incoherencias producto inactivo ↔ variantes activas (y al revés)? | **Sí**, ver F3. | — |
| ¿Se audita el cambio? | Parcial: variante registra `is_active` antes/después (`repository.rs:686`); el producto genera evento pero con **actor `None`** (`:445-446`), y no hay motivo/fecha propios. | `repository.rs:432-451`. |

---

## 3. Fallos y casos raros (con severidad)

**Alta**
- **F1 — Venta offline de un producto ya desactivado se acepta en silencio.** Ventana: el celular conserva su último inventario hasta sincronizar; el PC no filtra al importar (`workday_import/mod.rs:1585-1630`) ni avisa. Resultado: stock de un inactivo baja (posible negativo) y nadie lo ve en Faltantes/Alertas (solo activos: `shortages.rs:201`). Lo único que lo delata es la lista `negative_stock` del reporte de importación (`mod.rs:716-726`). *Arreglo sugerido:* no rechazar (la venta ya ocurrió) pero **advertir** en el reporte de importación y mostrar «Vendido estando desactivado» al dueño. Lo mismo para presentaciones inactivas/no vendibles.
- **F2 — Stock de inactivos invisible.** Valor, dormidos (`reports/repository.rs:788`), conteo y alertas lo excluyen. Un producto «descontinuado» con 40 cajas a costo sigue siendo capital del dueño. *Arreglo:* panel «Inactivos con stock» con valor al costo y botón «Liquidar/ajustar» (usa el kardex existente).

**Media-Alta**
- **F3 — Incoherencias producto/variante.**
  - Apagar el producto **no apaga variantes**: en el detalle siguen «Activo» bajo un producto «Inactivo» (`ProductDetail.tsx:282, 357`); «Variantes activas» cuenta las `is_active` sin mirar el producto (`:263`).
  - El listado cuenta agotadas/bajo mínimo por `v.is_active` **sin mirar `p.is_active`** (`inventory/repository.rs:1197-1198`) → un producto inactivo sale con etiqueta «Agotado» o «Bajo mínimo» (`Inventory.tsx:503-514`). El filtro de stock (`repository.rs:253-263`) igual: en «Todos», un producto inactivo aparece como «Agotado».
  - Al revés: producto activo con **todas** las variantes inactivas aparece en «Activos» con precio «—» y no se puede vender; el PC no tiene filtro de variantes para encontrarlo.
  - Reactivar el producto **no** reactiva variantes → «activo» que sigue sin venderse (el usuario no entiende por qué).
  - El mismo problema, en pequeño, con categorías: una categoría inactiva no afecta a sus productos (`repository.rs:104` solo oculta de listas).

**Media**
- **F4 — Sin motivo, fecha ni autor.** `Product`/`ProductVariant` no tienen `deactivated_at/reason/by` (`inventory/models.rs`); `UpdateProductDto` no trae actor y el evento se guarda con `None`. No se puede responder «¿por qué está apagado y desde cuándo?» ni armar «dormidos descontinuados».
- **F5 — Interruptor sin red de seguridad.** `ProductForm.tsx:136-146` / `VariantForm.tsx:338-347`: se apaga y se guarda, sin confirmar y sin avisar de stock restante, compras pendientes por recibir, vínculos con proveedores, ni de que el celular lo perderá en el próximo inventario. `deactivateProduct` existe sin usarse.
- **F6 — Compras: mensajes y flujos desiguales.** Registrar compra: claro (`supplier_purchases.rs:765`); lista de compra: «ya no existe o está inactivo» (`purchase_lists.rs:727`, no dice cuál ni cuál de las dos cosas); recibir una compra pendiente de un producto desactivado a mitad de camino **sí entra** (`receive.rs`). El producto desactivado conserva sus vínculos con proveedor (se ocultan en conteos `suppliers/repository.rs:65`, pero siguen en BD): hay que decidir en U-02/U-03 (081) cómo se muestran.
- **F7 — Códigos reservados por inactivos.** `sku`/`barcode` son `UNIQUE` sin considerar `is_active` (`002_products.sql:41-42`); el error es genérico («El código de barras ya está registrado en otro producto», `inventory/service.rs`) y no dice que lo tiene un producto **inactivo**. Mismo en importación (`import.rs:356-368`).
- **F8 — Importación Excel y productos inactivos.** El producto se busca por nombre **incluyendo inactivos** (`import.rs:389-398`): una fila de un producto existente inactivo crea una variante **activa** bajo un producto inactivo → nunca se vende ni viaja al celular, sin aviso.

**Baja**
- **F9 — Informes de devolución del vendedor resuelven por nombre** incluyendo inactivos (`seller_reports/validation.rs:53-60`): si hay un inactivo y uno nuevo con el mismo nombre, queda ambiguo y no enlaza.
- **F10 — Combos sugeridos** (`reports/insights/queries.rs:141-170`) no filtran activos: podrían sugerir combos con un producto desactivado (**no verificado en ejecución**).
- **F11 — Textos de ayuda prometen de más:** «los inactivos no se venden» (`training/content.ts:139, 154`, `tour/tours.ts:145`) no vale para el celular desactualizado (F1).
- **F12 — Carrito abierto en el celular** con un producto que desaparece al llegar un inventario nuevo: **no verificado** (no leí las pantallas de venta del celular). Conviene probarlo a mano.
- **F13 — Paridad:** el repositorio del celular tiene su propio módulo `inventory` en Rust (más viejo, migraciones hasta 047) con las **mismas** reglas de `is_active` (`wt-movil-integracion/src-tauri/src/modules/inventory/repository.rs:83,503,549,1089`); cualquier arreglo de §3 hay que hacerlo en ambos o decidir cuál sobrevive.

**Lo que está bien (no tocar):** vender/comprar/escanear/buscar excluyen inactivos; reposición y vínculos de proveedor los excluyen; devoluciones y anulaciones sí funcionan sobre ventas con inactivos; exportación a Excel separa «INACTIVOS» (`export.rs:319-346`); reactivar es seguro; el kardex y los ajustes siguen disponibles.

---

## 4. Propuesta de funciones (I-05)

Lo que **ya existe** y se puede aprovechar: kardex con motivos (`inventory_movements` + enum `movement_reason`: dañado, perdido, vencido, robo, uso interno, corrección de conteo, otro — `007_movement_reason.sql`; pantalla `KardexTable.tsx`, `StockMoveForm.tsx`); módulo `stocktake` completo en backend (`stocktake/*`, conteo por categoría, aplica diferencias con motivo); etiquetas con código de barras (`inventory/label.rs`, `barcode.rs`, `LabelPrintForm.tsx`); reabastecimiento con cobertura en días y sugerido (`suppliers/restock.rs:160-260`, `calc_days_of_cover`, `calc_suggested_qty`); listas de compra que reciben stock y actualizan costos con `cost_changes` (`purchase_lists.rs`, `receive.rs`); `suppliers.lead_time_days`/`visit_days`/`payment_terms_days` (`026_suppliers.sql`); «productos sin rotación» (`reports/repository.rs:769`); valor del inventario con «sin costo» y «negativos» (`inventory/repository.rs:1153`); auditoría con antes/después por campo.

Escala de esfuerzo: S ≈ ½–1 día, M ≈ 2–3 días, L ≈ 1 semana, XL > 1 semana (con pruebas de dinero e integridad exigidas por el preámbulo).

| # | Función | Valor para el dueño | Esfuerzo | Riesgo | Datos que ya existen | Dependencias |
|---|---|---|---|---|---|---|
| **0** | **Coherencia de «inactivo»** (arreglar F1, F3, F7, F8): apagar producto ofrece apagar variantes; etiquetas de stock sin mirar productos inactivos; advertencia al importar ventas de inactivos; error de código dice «lo tiene el producto inactivo X»; importación avisa/ofrece reactivar. | Quita confusión diaria y stock negativo oculto. | **M** | Bajo-medio (toca consultas muy usadas y la importación del viaje; exige pruebas de idempotencia del JSON y capacidad al APK viejo: el aviso viaja en el reporte, no en el formato). | Todo en §2. | Ninguna dura. Coordinar con paridad F13. |
| **1** | **Motivo + fecha + autor al desactivar** («descontinuado», «sin proveedor», «temporada», «otro»), diálogo de confirmación con advertencias (stock restante y su valor, compras sin recibir, proveedores vinculados, «el celular lo perderá en el próximo inventario»), **reactivar con un botón** y aviso «lleva N días: revisa precio/costo». Panel **«Inactivos con stock»** (valor al costo, botón ajustar/liquidar). | Responde «¿por qué lo apagué?» y recupera capital olvidado. | **M** | Bajo (migración aditiva: columnas `deactivated_at/by/reason` en productos y variantes; número ≥082 lo pide el coordinador). | `is_active`, kardex, audit antes/después, `deactivate_product` sin uso. | Evitar chocar con 081 (proveedor↔producto) en `ProductForm`/`ProductDetail`. Para «temporada» aprovechar `commercial_calendar` (opcional, después). |
| **2** | **Mínimo sugerido** (promedio diario de ventas × (días de reposición del proveedor + colchón)), mostrado como sugerencia con un botón «Aplicar», nunca automático. | Evita agotados y sobrestock sin hacer cuentas; es la base del reabastecimiento. | **S–M** | Medio (dinero no, pero decide compras; hay que explicar la cuenta y respetar ventas atípicas/devoluciones/cortesías, que ya se excluyen en `reports/repository.rs:1036`). | `units_sold_window`, `calc_days_of_cover` (`restock.rs`), `lead_time_days`. | **081** (para saber qué proveedor/plazo usar por producto). **U-05**: con cantidades fraccionarias el «mínimo» debe poder ser fraccionario. |
| **3** | **Reabastecimiento por proveedor → «Nueva compra»**: agrupar lo que está bajo el mínimo por proveedor (o «sin proveedor»), con cantidades sugeridas y costo estimado, en un clic crear la lista de compra; incluir solo activos. | Es la función de más retorno diario: del faltante a la orden en un paso. | **M** (mucho ya existe) | Medio (cantidades/costos que van a una compra real; ya hay validaciones de proveedor inactivo y presentaciones). | `restock.rs` (983 líneas: filtro, sugerido, costo de línea), `purchase_lists.rs`, `supplier_purchases.rs`, presentaciones `for_purchase`. | **081 + U-01/U-02/U-03** (es literalmente el mismo formulario). Presentaciones de compra. |
| **4** | **Rotación y «dormidos»**: ABC por ventas, días sin vender, capital inmovilizado (suma al costo) y lista **«sugerir desactivar»** (sin ventas en N días, con stock 0 o bajo) con confirmación masiva y motivo «sin rotación». | Libera capital y limpia el catálogo; en dulces ayuda a detectar lo que se va a vencer. | **M** | Bajo (solo lectura + usa la función 1 para desactivar). | `fetch_stale_products` (ya entrega valor al costo y «sin costo»), ventas con fecha. | Función 1 (motivo). Decidir si cuentan ventas del celular aún no importadas. |
| **5** | **Conteo físico guiado** (PC y celular): por categoría/bodega/ruta, conteo «ciego» opcional, lectura por código, diferencias con valor, ajuste con motivo, incluir opcionalmente inactivos con stock. | Detecta pérdidas y deja el stock confiable (hoy el backend existe y **el PC no tiene pantalla**). | **M** (UI PC) – **L** (con celular y guiado por ruta) | Medio (ajusta stock real; el conteo usa fórmula `stock actual + (contado − stock al contar)`, `stocktake/service.rs:310-315`, que ya tolera ventas durante el conteo). | `stocktake` completo, kardex, `Stocktake.tsx` del celular admin. | **I-01/I-02** (inventario del celular por producto) para contar camionetas; **U-05**: `counted_stock` es entero → «media caja» exige cambiar tipo. |
| **6** | **Historial por producto en línea de tiempo**: compras, ventas (con vendedor), devoluciones, ajustes, ediciones, cambios de precio/costo y activaciones/desactivaciones en una sola lista filtrable. | Responde «¿qué le pasó a este producto?» y «¿quién lo tocó?». | **M** | Bajo (lectura; cuidar rendimiento con miles de ventas: paginar por producto, índice `idx_sale_items_variant` ya existe). | Kardex (`KardexTable`), `audit` con `changes`, `snapshot prices` (`record_snapshot_prices`), `cost_changes` de recibos. | Función 1 (para mostrar el motivo). Presentaciones: decidir si se muestran como su variante base. |
| **7** | **Mermas, daños y vencimientos**: registrar merma con motivo (ya hay enum) y foto/nota; **fecha de caducidad opcional por entrada/lote** con alerta «vence en N días» y sugerencia de promoción/descuento. | Dulces caducan: dinero directo. Hoy solo hay «vencido» como motivo suelto, sin fecha ni lote. | **M** (reporte de mermas con lo que hay) / **XL** (lotes con caducidad y descuento por FEFO) | **Alto** en la versión con lotes: cambia cómo se descuenta stock en ventas del celular y en el viaje JSON (stock por lote ≠ stock por variante). | `movement_reason`, kardex, recibo de compra con `unit_cost`. | **U-05** (cajas fraccionadas) y I-01/I-02. Empezar por la versión M (reporte + alerta por fecha única por variante) y dejar lotes para después. |
| **8** | **Edición masiva** con vista previa y deshacer: categoría, precio, mínimo, proveedor, activo/inactivo, por filtro o selección. | Ahorra horas al cambiar listas de precios del proveedor. | **M–L** | **Alto** (dinero: respetar `money_step`/redondeo de moneda `service.rs:161-179`, no romper presentaciones con precio por regla «caja», y que el celular reciba precios coherentes con alerta de precio `price_warnings`). Deshacer = guardar antes/después (la auditoría ya lo hace por campo). | `bulk.rs` ya hace asignación masiva de vínculos con proveedor; audit con antes/después. | **081** (proveedor masivo ya existe en parte), **U-05** (precio proporcional de cajas), función 1 (activar/desactivar con motivo). |
| **9** | **Etiquetas y códigos de barras**: imprimir por lote/categoría/«lo recién comprado», asignar un código interno a lo que no tiene, etiqueta de **caja/presentación**; en el celular, **escanear con la cámara** para buscar o contar. | Menos errores al vender y contar. | **S–M** (imprimir en lote) / **M–L** (cámara en Android) | Bajo (PC) / medio (cámara: permisos Android, no probado aquí). | `label.rs`, `barcode.rs`, `LabelPrintForm.tsx`, códigos de presentaciones (`uq_presentation_barcode`). | Función 5 (conteo con escáner). Códigos únicos globales: ver F7. |

### Otras ideas que veo valiosas (no estaban en las semillas)

| # | Idea | Valor | Esfuerzo | Riesgo | Notas |
|---|---|---|---|---|---|
| **A** | **«Salud del catálogo»**: lista de productos sin costo, sin código, sin proveedor, sin mínimo, con precio ≤ costo, con margen negativo, con stock negativo (incluyendo inactivos). | Limpia datos antes de cualquier otra función; evita márgenes falsos. | **S** | Bajo | `variants_without_cost` y `negative_stock_variants` ya se calculan (`repository.rs:1165-1168`); `calcMargin`/`formatMargin` en front. |
| **B** | **Cuadre de camioneta al cierre**: lo que salió con el vendedor vs. lo vendido + devuelto + lo que queda. | Con 5 vendedores en ruta es la mayor fuga de dinero. | **L** | Medio-alto (nuevo flujo en el viaje JSON; capacidades para APK/PC viejos) | **Es la continuación natural de I-01/I-02**; no empezar antes. |
| **C** | **Aviso al vendedor «agotado/descontinuado»** en el celular (marca visible en el selector y mensaje cuando un producto desaparece tras sincronizar). | Evita llamadas «¿dónde está X?» (F12). | **S–M** | Bajo-medio (campo nuevo en el inventario del viaje: debe ser opcional para APK viejo). | Hoy el producto simplemente desaparece. |
| **D** | **Historial de costos y alerta de cambio de costo/margen** al recibir una compra. | Detecta cuando el proveedor sube precios y el margen se come. | **M** | Medio (dinero) | `receive.rs` ya devuelve `cost_changes`; falta guardarlos y mostrarlos. |
| **E** | **«Archivar»** = desactivar + esconder de listas por defecto + liberar el código de barras (renombrándolo con sufijo) tras confirmar. | Resuelve F7 sin borrar historial. | **S–M** | Medio (cambiar códigos que pudieron viajar en inventarios/ventas del celular: tocar solo si no hay ventas pendientes) | Evaluar contra el riesgo de F7 antes de hacerlo. |

---

## 5. Orden recomendado

1. **Función 0 (coherencia)** — pequeña, quita bugs reales (F1, F3, F7, F8) y es base de todo lo demás. *Hacerla junto con* la **1** (motivo/fecha/confirmación/panel «inactivos con stock»): comparten pantallas y migración.
2. **A (Salud del catálogo)** — S, barata y sin riesgo; deja datos limpios para sugerencias.
3. **2 + 3 (Mínimo sugerido y Reabastecimiento por proveedor)** — apenas aterrice **081** y U-01/U-03; es la de mayor valor diario.
4. **4 (Dormidos/rotación + «sugerir desactivar»)** — reutiliza lo anterior.
5. **5 (Conteo guiado)** — UI PC primero (backend listo), versión celular cuando cierre I-01/I-02.
6. **6 (Historial por producto)**.
7. **7 (Mermas/vencimientos)** — versión M primero; lotes (XL) solo si el dueño confirma que lo necesita.
8. **B (Cuadre de camioneta)** — después de I-01/I-02.
9. **8 (Edición masiva)** y **9 (Etiquetas)** — al final; la edición masiva espera a U-05 por dinero/redondeos.

**Por qué este orden:** primero lo que corrige errores y no depende de nadie (0, 1, A); luego lo que depende de 081; luego lo que depende de lo que se está construyendo en el celular (I-01/I-02) y de la venta fraccionada U-05 (5, 7, 8, B).

---

## 6. Decisiones que necesita el dueño

1. **¿Desactivar un producto debe apagar siempre sus variantes?** (recomendado: sí, con la opción visible al confirmar y reactivar en bloque).
2. **Venta de un celular desactualizado de algo ya desactivado:** ¿aceptar y avisar (recomendado, la venta ya ocurrió) o rechazar esa venta del lote?
3. **¿Los códigos de barras/SKU de productos inactivos se pueden reutilizar** (archivar renombra el código) o siguen reservados?
4. **¿Hay fecha de vencimiento en los dulces que importa controlar?** Define si 7 es M (alerta por fecha) o XL (lotes).
5. **¿El conteo físico se hace en el PC, en el celular, o en ambos?** (hoy solo el celular administrador tiene pantalla).

---

## 7. Límites de esta auditoría

- Solo lectura: **no ejecuté** la app, pruebas ni consultas; nada se probó en pantalla ni en Android.
- No leí las pantallas de venta del vendedor en el celular ni su carrito (F12) ni el flujo exacto de publicación del inventario por el relé (cuándo se regenera el inventario tras desactivar).
- Reportes de ventas históricos: inferidos del patrón de `is_active` (solo hay filtro en el CTE de inventario y en «dormidos»); no revisé cada consulta de `reports/`.
- El módulo `inventory` del repo del celular es una copia más antigua; lo verifiqué solo por las líneas de `is_active`.
- El documento `DISENO-VENTA-FRACCIONADA-2026-12-23.md` aún no existe en la raíz; las dependencias de U-05 salen de los tipos enteros actuales.
