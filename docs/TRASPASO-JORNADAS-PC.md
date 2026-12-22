> **HISTÓRICO:** traspaso de diciembre; las ramas actuales son `desktop-dulceria` (PC) y `movil-dulceria` (celular).

# Traspaso: arreglos de jornadas para la rama del PC (`recuperacion-ayer-v1`)

Para la sesión que trabaja el PC de la distribuidora. Lo escribió la sesión de
`vmobile-rutas-comerciales-`, que mantiene la **app del celular**.

## Acuerdo de trabajo

- **PC de la distribuidora:** `recuperacion-ayer-v1`. **Sin cajas** (decisión
  del dueño). **Roles sí se pueden agregar** (el dueño lo aprobó); no bloquean
  el piloto.
- **App del celular:** `vmobile-rutas-comerciales-`. Su parte de escritorio no
  se entrega a este cliente.
- **Una sesión por rama.** Esta sesión no toca `recuperacion-ayer-v1`.
- El contrato entre los dos es el archivo de jornada (`WorkdayExport` v1). Si
  alguna parte necesita cambiarlo, se avisa antes.

## Los 4 arreglos

Están en `vmobile-rutas-comerciales-`, en `src-tauri/src/modules/sales/workday_import.rs`
(un solo archivo). Tu importación está dividida en `workday_import/`, así que no
entran con cherry-pick: hay que adaptarlos. Revisa cada uno con `git show <commit>`.
Las pruebas de cada uno están en `src-tauri/tests/workday_sales_import.rs`.

### 1. `e02c5ef` — IVA y descuentos (el más grave)

**Problema:** con el IVA por defecto (19 %), el PC rechazaba **todas** las ventas del
celular, y también las que tenían descuento por línea.

**Contrato acordado (el servidor manda):**
- `sale.subtotal` = bruto = Σ `quantity × unit_price`.
- `sale.discount` = descuentos de línea + descuento global.
- `sale.total` = `subtotal − discount`.
- El IVA está **incluido** en el precio y lo calcula el servidor con
  `tax_rate_bps`. El `tax` que manda el celular es informativo: **no se rechaza
  por diferir**; solo se rechaza `tax < 0`.

En tu `workday_import/mod.rs`, líneas ~572-576: `device_sent_tax && sale.tax != expected_tax`
rechaza la venta. Es el mismo fallo.

**Pruebas:** `phone_sale_with_line_discount_imports_with_default_vat` (IVA 19 %,
descuento por línea).

### 2. `0a7f4dd` — Ventas en tiendas de ruta

**Problema:** las ventas en tiendas de ruta se rechazaban porque la tienda no es
un cliente con documento.

**Regla:** `customer_key` con prefijo `TDA:` (tienda asignada) o `local:` (creada en
el celular) → la venta entra **sin cliente** (`customer_id = NULL`); la tienda
queda en la jornada y en la visita. Un `CC:/CE:/NIT:/PAS:/TI:` que no exista sí
se rechaza.

**Pruebas:** `sales_at_route_stores_import_without_customer`,
`unknown_document_customer_is_still_rejected`.

### 3. `2c0eda1` — Reimportar reintenta las rechazadas

**Problema:** una venta rechazada (p. ej. faltaba stock) nunca se podía volver a
enviar: reimportar el mismo archivo repetía el resultado guardado.

**Regla:** mismo `device_id` + `export_id` + misma huella del contenido:
- si quedan rechazos reintentables → se reprocesan **solo** esos; las ya
  importadas se devuelven tal cual y no se duplican ni descuentan stock otra vez;
- si no → se repite el resultado (`replayed = true`).
Contenido distinto con el mismo `export_id` → error.

**Pruebas:** `reimporting_the_same_file_retries_only_rejected_sales`.

### 4. `0d5e43d` — Ventas anuladas en el celular y rechazos definitivos

**Problema:** una venta anulada en el celular (`status = "cancelled"`) contaba como
rechazo, así que la jornada nunca se daba por recibida y quedaba fuera de los
reportes.

**Reglas:**
- `status != "completed"` → va a una lista nueva `skipped` ("Anulada en el
  celular: no se importa"). **No** es un rechazo.
- Cada rechazo lleva `retryable: bool`:
  - `true` (falta algo en el servidor, se arregla y se reimporta): stock
    insuficiente, producto inexistente o fuera del catálogo, código de barras
    ambiguo, cliente con documento que no existe.
  - `false` (dato inválido en el archivo): esquema, id repetido, totales que no
    cuadran, etc.
- Si todos los rechazos son `retryable = false`, reimportar repite el resultado.
- La interfaz da la jornada por recibida si no queda ningún rechazo reintentable
  (`isWorkdayReceived` en `src/services/workdayImport.service.ts`).

**Pruebas:** `sale_voided_on_the_phone_is_skipped_not_rejected`,
`invalid_sale_data_is_a_permanent_rejection`, `missing_stock_is_a_retryable_rejection`.

## Prueba de compatibilidad (hecha en recuperacion-ayer-v1, f97670b)

`src/test/data/jornada-laura.json` y `jornada-andres.json` (14 ventas cada una) son
jornadas con el contrato actual del celular. **Nunca se han importado contra un
servidor**: hoy solo las usan las pruebas de la interfaz. Para importarlas en tu
PC hace falta sembrar:

- los 6 productos con código `7700000000012`, `…029`, `…036`, `…043`, `…050`,
  `…067` y precios 5500, 2800, 1800, 4200, 4800, 2600, con stock suficiente;
- los clientes `NIT:` que aparecen en `customer_key` (las ventas `local:` entran
  sin cliente);
- `tax_rate_bps = 1900`.

Con eso deben dar **0 rechazos**. Si las copias a tu rama como prueba de
integración, cualquier cambio que rompa el contrato entre el celular y el PC se
ve en la CI.

## Firma de jornadas

La app del celular de `vmobile-rutas-comerciales-` **todavía no firma** las
jornadas. Mientras `require_signature` esté apagado, tu PC las acepta. No lo
enciendas para la distribuidora hasta que el celular firme (ver tu
`docs/FIRMA-JORNADAS.md`); esa parte la hace esta sesión.
