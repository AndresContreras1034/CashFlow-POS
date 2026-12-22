# Presentaciones de venta: caja, media caja, un cuarto (migración 066)

Pedido del dueño: poder vender «media caja de…» sin que todos los productos tengan que
funcionar así, y que el valor se calcule a partir de una base. Sin IVA. El PC es solo del
administrador y **no vende**: las ventas llegan de las jornadas del celular.

## 1. Cómo funciona hoy (lectura del código)

| Tema | Hoy |
|---|---|
| Producto / variante | `products` (nombre, categoría) → `product_variants` (precio, costo, **stock INT en unidad base**, barcode, sku). Todo importe va en centésimas. |
| Categorías | `categories` agrupan productos; no tienen relación con cómo se vende. |
| Venta en PC | `create_sale` existe en el backend pero la pantalla ya no vende (CHANGELOG 0.1.4). Lo que vive es historial, anular, factura y devoluciones (063). |
| Celular → PC | Jornada **WorkdayExport v1** firmada. Cada línea trae `barcode`, `quantity` (entero), `unit_price`, `discount`, `tax`, `subtotal`. El PC resuelve el `barcode` con `barcode = $1 OR sku = $1 OR id::TEXT = $1` (`resolve_variant`), valida `subtotal = qty×precio − dto`, guarda `sale_items` y baja stock con `apply_route_sale_out` (un movimiento por línea). |
| Idempotencia | `imported_workday_sales (device_id, source_sale_id)` + `received_before` (misma venta reexportada con otro id). |
| PC → celular | `inventory_snapshot`: lista plana `{barcode, name, stock, price}` + `snapshot_id` con los precios enviados (el PC avisa si una línea llega a otro precio). El celular guarda cada `barcode` como un producto independiente con su stock. |
| Consumidores de `sale_items.quantity` | Reportes (unidades, margen = `unit_cost × quantity`), anulación de venta, devoluciones (063, repone `quantity` al stock), reposición sugerida, factura. **Todos suponen que `quantity` está en la unidad base y `unit_cost` es por unidad base.** |

## 2. Opciones de modelado

**A. Factor por variante (columna nueva en `product_variants`).** Obliga a duplicar variantes
(una «Caja», una «Media caja») que serían productos con stock propio: dos stocks para la misma
mercancía → doble conteo y descuadres. Descartada.

**B. Presentaciones sobre la misma variante (elegida).** Tabla nueva `product_presentations`
(variante, nombre, tipo, `units` entero ≥ 2, código propio, regla de precio, precio). El stock
sigue **solo** en la variante. Vender una presentación = vender `cantidad × units` unidades base.
Es aditiva (no toca tablas existentes), opcional y compatible con el celular tal cual está.

**C. Cambiar `sale_items.quantity` a «presentaciones».** Rompería devoluciones, reportes y
reposición (todos suponen unidad base). Descartada.

### Decisión de almacenamiento de la venta
`sale_items` sigue **en unidades base**. Una línea «2 × Media caja (6 u) a 7.500,00» se guarda como
12 u a 1.250,00 (mismo importe). Si el precio no se reparte entero entre las unidades (p. ej.
10,00 entre 12), se guardan **dos líneas** de la misma variante (`U−r` u al precio piso y `r` u
a piso+1 centésima): la suma de cantidad, importe bruto, descuento, subtotal e impuesto es
exacta, sin redondear ni inventar centavos. Cómo se vendió queda en `sale_presentation_lines`
(presentación, cantidad, unidades, precio) para trazabilidad. Con eso devoluciones (063),
compras (062), faltantes, reposición y reportes funcionan **sin cambios**: ven unidades base.
`unit_cost` = costo de la variante por unidad (correcto para el margen).

### Evitar doble descuento
Una sola vía: la importación baja stock **una vez por línea guardada en `sale_items`**
(cantidad base). La presentación nunca tiene stock propio; en el celular/snapshot su «stock» es
`floor(stock_variante / units)` solo informativo. Reimportar el mismo archivo no vuelve a
descontar (idempotencia existente, cubierta por prueba).

## 3. Compatibilidad con el celular y el APK en campo

* **No cambia el formato v1.** Una presentación con código llega al celular como **un producto
  más** del snapshot (nombre «Producto · Media caja», su `barcode`, su `price`, su stock en cajas
  enteras). El celular lo vende como cualquier producto; la línea del archivo trae ese `barcode`
  y el PC lo reconoce como presentación. El APK actual **no necesita cambios** para vender
  presentaciones.
* Ventas viejas: el `barcode` de la variante se resuelve primero y exactamente igual que hoy;
  una presentación solo se busca si ninguna variante usa ese código. Las ventas hechas con la
  app vieja se importan idénticas (prueba `old_phone_sales_import_exactly_as_before`).
* Una presentación **desactivada** deja de enviarse, pero su código sigue importando ventas ya
  hechas en campo con un snapshot anterior.
* El código de la presentación no puede coincidir con barcode/sku/id de ninguna variante (se
  valida al guardar y el snapshot omite colisiones posteriores).
* Si un producto no tiene presentaciones (el caso normal) el snapshot y la importación son
  idénticos a antes.

### Qué mejoraría en el celular (opcional, NO obligatorio, no rompe v1)
Hoy, mientras el celular no recibe un snapshot nuevo, vender una caja **no baja el stock local
de la unidad** (cada `barcode` tiene su stock) y viceversa; el PC siempre queda correcto porque
es la fuente de verdad. Para que el celular muestre el stock cruzado haría falta (solo UI/DB
local, sin tocar el export):
1. `CashFlow-POS-vmobile/src/types/workforce.ts` → `CatalogEntry`: campos opcionales
   `base_barcode?: string` y `units?: number`.
2. `src/utils/mobileWorkday.ts` → `parseInventorySnapshot`: aceptar esos campos (hoy ignora
   los desconocidos).
3. `src/db/mobileDb.ts` → `PRODUCTS_WITH_STOCK` (CTE `pending`) y `soldByBarcode`: restar
   `cantidad × units` al producto base cuando se vende una presentación, y `floor(base / units)`
   al mostrar su stock.
4. El PC enviaría esos dos campos extra en `SnapshotProduct` (cambio compatible: el celular
   viejo los ignora). **No implementado todavía** porque el pedido prohíbe tocar el celular.
Mientras tanto la advertencia existe: un vendedor podría vender más cajas de las que caben porque
el celular ve dos stocks; el PC lo deja en negativo con aviso (flujo de faltantes ya existente).

## 4. Regla de cálculo (configurable por presentación)

`price_rule`: `unidad` (precio de la variante × unidades), `caja` (precio de otra presentación
× unidades / unidades de esa caja) o `manual`. Más `adjust_bps` (ajuste del prorrateo en puntos
base, −90 %…+1000 %) y `rounding_step` (redondeo al múltiplo más cercano, mitad hacia arriba, un
solo redondeo al final). Todo en enteros / `i128` (Rust) y `BigInt` (TypeScript): sin flotantes.
`fraction_units(caja, num, den)` rechaza fracciones que no den unidades enteras (p. ej. un cuarto
de una caja de 10). La vista previa (`preview_presentation`) calcula en el servidor lo mismo que
se guardaría y muestra precio, precio suelto, ahorro, costo y margen. El precio guardado es una
foto (estable para los celulares); «Recalcular precios» muestra los cambios y solo aplica si se
confirma.

## 5. Impacto
* **Devoluciones (063):** sin cambios; operan sobre `sale_items` en unidades base. Devolver «una
  media caja» = devolver 6 unidades de esa línea.
* **Compras (062):** sin cambios; se compra y recibe en unidades base. (Una futura «comprar por
  cajas» sería solo captura: cantidad × units antes de enviar.)
* **Reportes:** unidades, costo y margen correctos al no cambiar la unidad. Un reporte «ventas por
  presentación» puede leerse de `sale_presentation_lines` (no implementado).
* **Nómina:** sin impacto (ventas por total).
* **IVA:** no se usa en lo nuevo. La importación sigue calculando el impuesto incluido con la
  configuración existente y lo reparte entre las líneas partidas sin perder centavos.

## 6. Límites conocidos
* El PC no vende; no hay selector de presentación en una pantalla de venta porque no existe tal flujo.
* El stock cruzado en el celular (ver §3) queda para cuando se pueda tocar el celular.
* Cambiar `units` de una presentación no reescribe ventas pasadas (ya están en unidades base).
* El `tax` por línea del archivo es informativo (contrato v1): el PC no lo usa, igual que con productos normales.

## Revisión de funciones con dinero (2026-12-22)

* **Unidades inmutables:** una presentación que ya tiene ventas (`sale_presentation_lines`) o cuyo código ya
  viajó a los celulares (aparece en algún `inventory_snapshots`) no permite cambiar `units` ni el tipo: se crea
  otra y se desactiva la anterior. Razón: el celular no envía las unidades, así que el importador usa las actuales;
  si cambiaran, un celular con el inventario viejo descontaría mal (caja de 12 pasada a 24 → 48 en vez de 24).
  Si aun así difieren de ventas previas (cambio hecho por otra vía), el reporte de importación trae `units_warnings`.
* **Códigos únicos entre variantes y presentaciones:** un trigger (069) impide que el código de barras o SKU de
  una variante coincida con el de una presentación (la variante tiene prioridad al importar y la caja se leería como 1 unidad).
  Quedan sin cubrir los códigos puramente numéricos que coincidan con el `id` futuro de una variante.
