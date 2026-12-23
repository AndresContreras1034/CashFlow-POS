# Diseño: venta fraccionada (casilla «Caja») — U-05

Autor: ARQUITECTO (solo lectura). Fecha: 2026-12-23. Base leída: `wt-pc-integracion` (`feat/pc-integracion`) y `wt-movil-integracion` (`feat/movil-integracion`), `CONTRATO-VIAJE-INTEGRIDAD.md`, `CONTRATO-VENTAS-DEVOLUCIONES-EDICION.md`, `CONTRATO-CAPACIDADES.md` (celular), `COBRO-SIMPLIFICADO-PC.md`, `CAJAS-PRESENTACIONES.md`, `NOMINA-AJUSTE-POR-EDICION.md`, `BACKLOG-GRANDE §12 U-05 y §16`, y el código citado en cada sección.

Leyenda: **DECIDIDO** = lo dijo el dueño o lo impone el código/contrato existente. **PROPUESTA (confirmar)** = mi recomendación; el coordinador/dueño puede cambiarla antes de implementar.

## 0. Decisión del dueño y términos

**DECIDIDO (dueño, §16):**
1. Solo las variantes con la casilla **«Caja»** admiten cantidades fraccionarias (0,5; 0,25; 0,125…). Las demás siguen en enteros, idéntico a hoy.
2. La casilla se marca **al crear o editar la variante** (PC).
3. **El vendedor escribe el número** (acepta coma o punto: «0,5», «0.125»).
4. **El precio de la línea es proporcional**: precio × cantidad.

**Términos para no confundirse:**
- **Variante «Caja»** = `product_variants.fractional = true`. Es una *capacidad de la variante* («se puede vender en fracciones»), no una presentación.
- **Presentación** (migración 066, `product_presentations`: «caja de 12», «media caja»…) = paquete de N unidades *enteras* de una variante. Sigue igual y **nunca es fraccionaria** (ver §4.6).
- **qty_milli** = cantidad expresada en milésimas de unidad (entero). 1 unidad = 1000.

**Hechos del código que condicionan el diseño (verificados):**
- Dinero: `i64` en **centésimas**; COP = `decimals 0` ⇒ paso de moneda = 100 centésimas (`types/money.rs`: `round_ratio_to_currency`, mitad hacia afuera de cero, un solo redondeo).
- PC (Postgres): `product_variants.stock INT`, `stock_min INT`, `allow_negative`; `inventory_movements.quantity/stock_before/stock_after INT`; `sale_items.quantity INT`; `sale_return_items.quantity INT`; `sale_presentation_lines.quantity INT`; `supplier_purchase_items.quantity INT (1..100000)`; `stocktake_lines.stock_at_count INT`. Los descuentos de stock pasan por pocas funciones (`inventory/repository.rs`: `apply_stock_entry/out/route_sale_out/return/adjustment`, `update_variant`, `create_variant`, importación XLSX) — superficie acotada.
- Celular: SQLite versionado por `PRAGMA user_version`; `MIGRATIONS` tiene **10** entradas (V1…V10). No existe V11 en ningún `wt-movil-*`. Las ventas se guardan como JSON en `sales.data` (`items[].quantity` número); el stock se **calcula** (`PRODUCTS_WITH_STOCK`, CTE en `mobileDb.ts` ~líneas 585-700) desde `snapshot_products(barcode, stock, base_barcode, units)` menos lo vendido pendiente; el celular ve solo «productos» planos por `barcode` (cada variante del PC es un `barcode`).
- Línea de jornada (`WorkdaySaleItem`): `quantity: i32` obligatorio, `unit_price`, `discount`, `tax`, `subtotal`. El PC exige `subtotal == quantity × unit_price − discount` y `sale.subtotal == Σ quantity × unit_price` (`prepare_sale`). El **IVA lo calcula el servidor sobre el total** (`tax_included_in`) y lo reparte por líneas con `allocate_proportionally`: solo depende de importes, no de cantidades.
- Devoluciones (`returns/calc.rs`): valor acumulado `f(k) = redondeo(total·k/Q)`, cada devolución = `f(ya+ahora) − f(ya)`. **Ya es el modelo correcto para fracciones**; solo cambia el tipo de `Q` y `k` (de `i32` unidades a `i64` milésimas).
- Nómina: la comisión es sobre `sales.total` (más ajustes por edición, que son importes). **No depende de cantidades.**
- CSV del celular: separador `;`, decimales con coma (`utils/csv.ts`). Moneda del celular: `setMoneyConfig` desde sus propios ajustes (no la lee del PC).

---

## 1. Representación exacta de la cantidad

### 1.1 Regla — DECIDIDO (propuesta del encargo, validada)
**Cantidad = entero en milésimas (`qty_milli`), escala fija 1000, precisión máxima 3 decimales.** Nunca flotantes en ningún sitio que guarde, sume, compare o viaje.

Por qué:
- 0,1 + 0,2 ≠ 0,3 en flotantes; el stock es un acumulado de miles de movimientos y debe cuadrar al milésimo. Con enteros la suma es exacta y asociativa.
- 3 decimales cubren 1/2, 1/4, 1/8 (0,125 exacto), 1/16 (0,0625 **no**: ver 1.3) y 1/3 no se pretende. Es la misma escala que ya usa la importación de presentaciones (`fraction_units`) para evitar fracciones imposibles.
- Cabe de sobra: máximo por línea 100 000 u = **100 000 000 milli**; `i64` aguanta 9,2·10¹⁸. El producto `precio_centésimas × qty_milli` llega a ~10¹⁷–10¹⁸: en Rust se calcula en `i128` (como ya hace `round_ratio_to_currency`), en TS con `BigInt` (un `number` pierde precisión sobre 2⁵³ ≈ 9·10¹⁵).

### 1.2 Tipos por capa
| Capa | Tipo | Nombre | Notas |
|---|---|---|---|
| Rust (PC) | `i64` | `qty_milli` | Módulo nuevo `src-tauri/src/types/quantity.rs` (parse/format/`line_amount`); constantes `QTY_SCALE=1000`, `QTY_MAX_MILLI=100_000_000`. Productos intermedios en `i128`. |
| Postgres | `BIGINT` | `*_milli` (`stock_milli`, `quantity_milli`, `stock_before_milli`…) | Columnas **nuevas** junto a las INT existentes (ver §4.1). |
| SQLite (celular) | `INTEGER` (64 bits) | `stock_milli`, `qty_milli` (en JSON de ítems) | SQLite no tiene decimales exactos: entero. `json_extract` devuelve entero exacto. |
| TypeScript | `number` entero seguro para guardar/sumar (≤ 10⁸ por línea, Σ cabe) y **`BigInt` solo para `precio × milli`** | `qtyMilli` / `qty_milli` | Parseo de texto con función propia **sin `parseFloat`**. |
| JSON (viaje) | número **entero** | `quantity_milli` | Nunca un decimal en el JSON de viaje (ver §5.1). |

### 1.3 Precisión y «0,0001» — DECIDIDO
- Máximo **3 decimales**. «0,0001» **no se redondea en silencio**: se **rechaza con mensaje** («Máximo 3 decimales: la cantidad mínima es 0,001.»). Motivo: el vendedor vería un precio que no corresponde a lo que escribió.
- «0,0625» (1/16) también se rechaza (4 decimales). Si el dueño quiere 1/16 hay que pasar a escala 10 000 (cambio global de la constante; por eso el JSON no lleva la escala sino que la **capacidad `fractionalSales=1` la fija en 1000**; una escala distinta sería otra capacidad).
- Cantidad mínima 0,001; máxima 100 000,000 por línea (ya existe `MAX_ITEM_QUANTITY = 100_000` en `advances.ts`). Cero, negativos, vacío → «Escribe una cantidad mayor que cero».
- Una línea cuyo importe **redondea a $0** con precio > 0 se rechaza (§3.3).

### 1.4 Parseo de lo que escribe el vendedor — DECIDIDO (acepta coma o punto)
Función única `parseQty(text) → { milli } | { error }` (TS en celular y PC; réplica en Rust para importar XLSX y las pruebas cruzadas). Reglas exactas:
1. `trim`; vacío → error.
2. Solo dígitos y **un** separador decimal (`,` o `.`). Dos separadores («1.000,5», «1,000.5», «1,5,2») → error «Escribe solo un separador decimal: 0,5 o 0.5» (no hay separador de miles: «1.000» se lee como **1** unidad con 3 decimales, es decir 1,000 = 1; se documenta en la ayuda del campo).
3. Admite «.5» y «5.» → 0,5 y 5. Rechaza signo, espacios internos, notación científica (`1e2`), fracciones escritas («1/2»), letras.
4. Más de 3 decimales significativos → error (§1.3); ceros sobrantes se aceptan («0,500» = 0,5).
5. Entero parseado sin flotantes: `whole*1000 + frac padded a 3 dígitos`.
6. Si la variante **no** es «Caja», solo se aceptan enteros: «0,5» → «Este producto se vende por unidades enteras.»

Formato de salida `formatQty(milli, {glyph})`: entero → «3»; si no, coma decimal sin ceros finales («0,125», «2,5»). Con `glyph:true` (solo pantalla del celular) 500→«½», 250→«¼», 750→«¾», 125→«⅛», 375→«⅜», 625→«⅝», 875→«⅞» cuando la parte entera es 0; con parte entera: «1½» (entero + glifo). **Nunca glifos en CSV, PDF, ticket ni JSON** (fuentes térmicas/Excel); ahí siempre «0,5». `aria-label` del glifo = el decimal.

---

## 2. Dónde vive la casilla «Caja» y cómo viaja

### 2.1 PC — DECIDIDO (la casilla), PROPUESTA (nombres)
- Columna `product_variants.fractional BOOLEAN NOT NULL DEFAULT FALSE` (en español de interfaz: casilla **«Caja»**). Nombre interno `fractional` para no chocar con «caja» de presentaciones.
- **Migración PC: `082_venta_fraccionada.sql`** (verificado: el árbol integrado llega a 080; `081_proveedor_productos.sql` existe solo en `wt-pc-ui-proveedor`; **el coordinador debe reservar 082 y 083**). Aditiva y re-ejecutable (`IF NOT EXISTS`, backfill idempotente). 083 queda reservada para el endurecimiento final (§8, paso F-13).
- Dónde se edita: `VariantForm.tsx` (crear/editar variante, PC), DTO `CreateVariantDto/UpdateVariantDto` (`fractional?: boolean`), `create_variant` y `update_variant` en `inventory/repository.rs`, modelo `ProductVariant`, `types/index.ts`.
- **Regla de apagado — PROPUESTA (confirmar):** no se puede **apagar** la casilla si la variante ya tiene stock fraccionario (`stock_milli % 1000 <> 0`) o alguna línea de venta/movimiento fraccionario. Mensaje: «Esta variante ya se vendió o tiene stock en fracciones; no se puede volver a unidades enteras.» Encenderla siempre se puede. (Misma filosofía que «unidades inmutables» de presentaciones.)
- La casilla es **solo del PC**. El celular no crea ni edita variantes: su `VariantForm.tsx` (heredado, usado por `ProductDetail`) no entra en el viaje; verificar al implementar que el celular no ofrece alta de variantes en producción; si la ofreciera, la casilla no existe allí (solo enteros).

### 2.2 Cómo viaja en el inventario hacia el celular (PC → celular) — DECIDIDO (aditivo)
En `inventory_snapshot.products[]` (`workday_import/snapshot.rs::SnapshotProduct`), **solo para variantes con la casilla** (para las demás el archivo queda byte a byte igual que hoy):
```json
{ "barcode": "7700000000043", "name": "Queso · Bloque", "stock": 2, "price": 1200000,
  "fractional": 1, "stock_milli": 2500 }
```
- `fractional`: `1`. Ausente = no fraccionable.
- `stock_milli`: stock exacto. `stock` sigue presente y entero = `FLOOR(stock_milli/1000)` (para APK viejo: ve 2, no 2,5; conservador, nunca vende de más). Con stock negativo −0,5: `stock = −1` (floor) y `stock_milli = −500`.
- Las **presentaciones** (`base_barcode`+`units`) **nunca** llevan `fractional`. Su `stock` = `FLOOR(stock_milli / (units*1000))`.
- Aditivo a nivel raíz: `currency_decimals` (0..2) — **PROPUESTA**: el celular redondea fracciones con el valor del *PC*, no con el suyo, para que ambos lados calculen lo mismo (§3.2). Ausente = 0 (COP, lo vigente).
- No se agrega el campo a `prices` de `inventory_snapshots` (la comparación de precios por `barcode` no cambia).

### 2.3 Celular (SQLite) — migración **V11** (verificado libre)
`SCHEMA_V11` (en `mobileDb.ts`, **agregar** al arreglo `MIGRATIONS`, no editar V1–V10):
1. `ALTER TABLE snapshot_products ADD COLUMN fractional INTEGER NOT NULL DEFAULT 0`; `ADD COLUMN stock_milli INTEGER`.
2. `DROP TRIGGER IF EXISTS snapshots_flatten` y recrearlo con `snapshotRowsSql` ampliada: `fractional = (json_extract(j.value,'$.fractional') = 1 AND typeof(...)='integer')`, `stock_milli = CASE WHEN typeof(json $.stock_milli)='integer' THEN json $.stock_milli ELSE json $.stock * 1000 END`. Un `fractional` mal formado = 0; un `stock_milli` incoherente con `stock` (|stock_milli/1000 − stock| > 1) se ignora y se usa `stock*1000`.
3. `REBUILD_SNAPSHOT_PRODUCTS` (ya existe) para rellenar desde el último inventario guardado (también si se repite).
4. `sale_edits`: `ADD COLUMN stock_delta_milli TEXT`; relleno `UPDATE sale_edits SET stock_delta_milli = (SELECT json_group_object(key, value*1000) FROM json_each(stock_delta))` para las ediciones existentes (enteras ⇒ ×1000 exacto). Las nuevas escriben ambas (`stock_delta` = Δ redondeado hacia arriba en valor absoluto para lectores viejos de respaldo; la verdad es `stock_delta_milli`).
5. Las ventas ya guardadas **no se reescriben**: el JSON de ítem sin `qty_milli` se lee como `quantity*1000` (`COALESCE(json_extract(i.value,'$.qty_milli'), json_extract(i.value,'$.quantity')*1000)`).
- Respaldo/restauración: `parseMobileBackup` ya compara contra `MIGRATIONS.length`; un respaldo V10 restaura en V11 sin cambios; uno V11 en app V10 se rechaza con el mensaje existente («versión más nueva»). Probar en `backupRoundtrip.test.ts`.
- `MobileProduct` gana `fractional: boolean` y `stock_milli: number`; `stock` queda = `floor(stock_milli/1000)`.

---

## 3. Cálculo del importe de línea, descuentos, IVA, comisión, totales

### 3.1 Fórmula — DECIDIDO (proporcional) + PROPUESTA (detalle de redondeo)
```
si qty_milli % 1000 == 0:      gross = unit_price × (qty_milli / 1000)           // EXACTAMENTE como hoy, sin redondeo
si no (solo variantes «Caja»): gross = round_half_away( unit_price × qty_milli / 1000 , al paso de la moneda )
net_línea = gross − descuento_línea
```
- `round_half_away` ≡ `round_ratio_to_currency(unit_price × qty_milli, 1000, decimals)` ya existente (mitad hacia afuera de cero; con COP el resultado es múltiplo de 100 centésimas = pesos enteros). Nueva función pública `line_amount(unit_price, qty_milli, decimals) -> Option<i64>` en `types/quantity.rs` y réplica TS con `BigInt`.
- **Las líneas de cantidad entera no cambian ni un centavo** (incluso si algún precio histórico no fuera múltiplo del paso): garantiza «jornada vieja idéntica».
- Precio unitario `unit_price` (centésimas por **unidad entera**) viaja y se guarda sin cambios en `sale_items.unit_price`; el importe fraccionado vive en `sale_items.subtotal`.

### 3.2 Quién redondea y cuándo (una sola vez) — DECIDIDO
1. **El celular redondea una vez**, al fijar la línea (carrito/edición), con `decimals` = el `currency_decimals` del último inventario del PC (si falta, el suyo; mismo valor que hoy en la práctica: 0).
2. Ese valor es `items[].subtotal + discount` en el JSON. **Nadie lo vuelve a redondear.**
3. El **PC recalcula con la misma función** y exige **igualdad exacta** (`item.subtotal == line_amount(...) − discount`); si no, rechaza esa venta («El subtotal de X no coincide con cantidad × precio − descuento (cantidad 0,5)»), como hoy. No “corrige” ni tolera ±1: un desfase indica `decimals` distintos y debe verse.
4. Descuentos de línea, descuento global, IVA y comisión se calculan **sobre importes ya redondeados** con las reglas actuales. Ningún cálculo posterior usa la cantidad para producir dinero, **excepto** devoluciones (§6.1) y costo/margen (§4.5), que usan fórmulas acumuladas explícitas.
5. Misma variante dos veces en el carrito: **se fusiona en una línea sumando milésimas antes de calcular el importe** (si no, 0,5+0,5 de $3.333 daría $3.334 ≠ $3.333). El carrito ya fusiona por variante al escanear; se mantiene y se prueba (caso V).

### 3.3 Importe cero y mínimos — PROPUESTA (confirmar)
Si `precio > 0` y `gross` redondea a 0 (ej.: $333 × 0,001 = $0,333): se rechaza en el celular («Esa cantidad cuesta menos de la unidad mínima de la moneda; sube la cantidad.») y en el PC la línea se rechaza igual. Precio 0 (cortesía) sigue permitido como hoy.

### 3.4 Descuentos
- Descuento de línea: entero en centésimas, `0 ≤ descuento ≤ gross` (validación vigente, aplicada al `gross` ya redondeado).
- Descuento global: `allocate_proportionally` sobre `subtotal` de líneas, sin cambios.
- Cortesía (total 0) sin cambios.

### 3.5 IVA (incluido en el total) — sin cambios de lógica
`tax_included_in(total, bps, decimals)` y reparto con `allocate_proportionally` por `net` de línea. El `tax` del archivo es informativo. Ejemplo en §9 (caso J).

### 3.6 Comisión y nómina — sin cambios de lógica
Comisión = regla vigente sobre `Σ sales.total` (incluye lo fiado) − devoluciones + ajustes por edición. Todo son importes. El ajuste por edición (`base_delta`) = total nuevo − total viejo: importes. **Lo que sí exige prueba:** que una edición fraccionaria produzca el `base_delta` correcto (caso M) y que la devolución fraccionaria descuente el valor acumulado exacto (caso N).

### 3.7 Totales, pagos y fiado
`sale.subtotal = Σ gross_línea`; `discount = Σ desc_línea + global`; `total = subtotal − discount`; **pagado + fiado = total** exactamente (enteros). El celular valida igual que hoy y el PC igual que hoy (`workday.ts`, `prepare_sale`). Fiados, abonos y vencimientos: sin cambios.

---

## 4. Stock

### 4.1 Columnas — PROPUESTA (confirmar)
Patrón general **«columna `_milli` verdad + columna entera heredada derivada por trigger»** para que el código viejo no se rompa durante la migración y las rutas no convertidas fallen *fuerte* en variantes fraccionarias en vez de equivocarse en silencio:

| Tabla | Nueva columna (verdad) | Columna heredada | Regla del trigger `BEFORE INSERT OR UPDATE` |
|---|---|---|---|
| `product_variants` | `stock_milli BIGINT NOT NULL`, `fractional BOOLEAN` | `stock INT` | si cambia `stock_milli` ⇒ `stock := floor_div(stock_milli,1000)`. Si solo cambia `stock` (escritor viejo): si `fractional` ⇒ **EXCEPCIÓN** «usa stock_milli en variantes Caja»; si no ⇒ `stock_milli := stock*1000`. |
| `inventory_movements` | `quantity_milli`, `stock_before_milli`, `stock_after_milli` | `quantity`, `stock_before`, `stock_after` | `quantity := CEIL(quantity_milli/1000.0)`, `stock_*` := floor; si llegan solo los enteros ⇒ milli = ×1000. Movimiento fraccionario con `CHECK (quantity_milli > 0)`. |
| `sale_items` | `quantity_milli BIGINT` | `quantity INT` | `quantity := CEIL(quantity_milli/1000.0)` (≥1: cumple `CHECK quantity>0`); si solo llega `quantity` ⇒ `quantity_milli := quantity*1000`. |
| `sale_return_items` | `quantity_milli` | `quantity` | igual |
| `seller_return_report_items` (+ `sold_qty`, cantidades aceptadas) | `*_milli` | enteras | igual |
| `stocktake_lines` (esperado/contado/`stock_at_count`) | `*_milli` | enteras | igual |

- `stock_min` **sigue entero en unidades** (PROPUESTA). «Poco» = `0 < stock_milli ≤ stock_min*1000`; «Agotado» = `stock_milli ≤ 0`.
- Backfill: `stock_milli = stock*1000`, `quantity_milli = quantity*1000` (re-ejecutable). Para tablas grandes (`sale_items`, `inventory_movements`) el `UPDATE` va por lotes dentro de la migración y se prueba en `migration_upgrade.rs` sobre una base 080 con datos.
- Restricciones nuevas: `CHECK (allow_negative OR stock_milli >= 0)` (reemplaza en efecto a la de 034), `CHECK (fractional OR stock_milli % 1000 = 0)`, `CHECK (qty en 1..100000000)` en líneas. La `CHECK` heredada sobre `stock` se mantiene.
- Por qué *no* convertir todo a milli de golpe ni usar `stock` generada: `ProductVariant` se lee con `query_as!/RETURNING *` y hay ~50 sitios que leen `stock`; convertir `stock` en generada obliga a reescribir todos los `UPDATE` a la vez (un solo PR gigante, imposible de repartir entre agentes). El trigger permite convertir módulo a módulo.
- **Alternativa descartada:** guardar fracción aparte (`stock` entero + `resto_milli`): acarreos y negativos hacen errores; no.

### 4.2 Descuentos de stock fraccionarios
Todas las operaciones de `inventory/repository.rs` pasan a recibir y devolver `qty_milli`; `StockOutDto/StockEntryDto.quantity` se mantiene (entero, compatibilidad) y se agrega `quantity_milli: Option<i64>` (si viene, manda). Una venta importada baja `Σ qty_milli` **por línea guardada** (un movimiento por línea, como hoy — `apply_route_sale_out`), idempotencia por `imported_workday_sales` intacta. Presentaciones: `split_sale_line` opera en unidades enteras; para variantes «Caja» la base consumida = `cantidad × units × 1000` milli.

### 4.3 Stock negativo y mínimo
- **Venta ya ocurrida** (ruta): entra aunque deje negativo (`apply_route_sale_out`, regla vigente) — también en milli: stock 0,250 y venta 0,5 → −0,250 con aviso/faltante (flujo de faltantes existente). En el celular: confirmación «Stock: 0,25 — ¿vender 0,5?» (`oversell.ts`, comparando en milli).
- Salidas manuales/ajustes del PC: respetan `allow_negative` en milli.
- **Mínimo**: entero en unidades (§4.1). Alertas, reposición (`reports/repository.rs:1062`, `suppliers/restock.rs`, `shortages.rs`) pasan a comparar milli.

### 4.4 Valor del inventario
`Σ stock_milli × cost / 1000` en **NUMERIC** y se redondea **una sola vez al total** (igual que hoy `SUM(stock::NUMERIC*cost)::BIGINT`). Sitios a cambiar: `reports/repository.rs` (~784, 805, 875-882, 896-904, 955), `reports/insights/queries.rs` (115, 151), `inventory/export.rs` (161, 167 `stock * pesos(...)`), `get_inventory_value`, `days_cover` (pasa a milli). Para variantes enteras el resultado es **idéntico** (stock_milli = stock×1000).

### 4.5 Costo y margen
`sale_items.unit_cost` queda por **unidad entera**. Costo de línea = `unit_cost × quantity_milli / 1000` en NUMERIC dentro de la agregación (`SUM(si.unit_cost::NUMERIC * si.quantity_milli) / 1000`), redondeado una vez al final de cada agregado (no por línea). Margen = ingresos − costo. «Unidades vendidas» pasa a `units_sold_milli` (+ `units_sold` heredado = floor, para consumidores viejos del DTO).

### 4.6 Presentaciones/cajas ↔ variante «Caja» — DECIDIDO (coexisten) + PROPUESTA (UI)
- Una presentación sigue siendo «N unidades enteras de la variante». Vender 2 × «caja de 6» baja 12 u = 12 000 milli de la variante, sea o no «Caja». El stock de la presentación = `FLOOR(stock_milli / (units×1000))`. Ej.: stock 5,5 u y caja de 6 → 0 cajas.
- La presentación **no** se vende fraccionada (su fila en el inventario no lleva `fractional`; la UI del celular solo ofrece enteros para ella). La fracción se vende con el **código de la variante «Caja»**.
- Las presentaciones «media/cuarto» (066, `fraction_units`) siguen válidas con unidades enteras; si el dueño marca «Caja» en una variante que ya tiene presentación «media», el PC muestra aviso (no bloquea): «Esta variante ya admite fracciones; la presentación “media” puede ser redundante.»
- Unidades de presentación inmutables (069/074) siguen. `received_before` y `units_warnings` no cambian de lógica.

### 4.7 Compras al proveedor — PROPUESTA (alcance v1)
Las compras (`supplier_purchase_items.quantity 1..100000`, compra por presentación 075, recepción de listas) **siguen en enteros**: se compran/reciben unidades enteras de la variante «Caja» (la «caja» comprada). La recepción suma `quantity*1000` a `stock_milli`. Compras fraccionarias (2,5 cajas) quedan **fuera de v1** (anotar como mejora). `cost` por unidad entera; el costo promedio/último costo no cambia.

### 4.8 Conteo físico y ajustes
`stocktake` y `apply_stock_adjustment`: el conteo de una variante «Caja» admite decimales (3) con el mismo `parseQty`; para las demás, entero. Diferencias en milli. XLSX de importación de inventario (`inventory/import.rs`): columna opcional «Caja (Sí/No)»; stock con decimales solo si la fila es «Caja»; si no: «Fila N: el stock debe ser entero (la variante no es Caja)». Exportación XLSX agrega la columna «Caja» y escribe stock con coma decimal si aplica.

---

## 5. Lo que viaja en el JSON (jornada e inventario) y compatibilidad

### 5.1 Campos nuevos — DECIDIDO (aditivos; `schema_version` sigue 1; la firma cubre todo el payload)
**Capacidad (PC → celular), `agenda.json.capabilities`:** `"fractionalSales": 1|0`. Constante `CAP_FRACTIONAL_SALES` en `agenda/capabilities.rs` y campo `fractional_sales` en `Capabilities` (`#[serde(rename_all="camelCase")]` ya lo serializa como `fractionalSales`). Se pone en **1 solo en el último paso** (§8, F-12), cuando todo lo de abajo está implementado y probado. Cambiar la capacidad cambia la huella y republica sola.

**Inventario (PC → celular):** `products[].fractional`, `products[].stock_milli`, raíz `currency_decimals` (§2.2).

**Jornada (celular → PC), en cada `sales[].items[]`:**
- Línea entera (lo de hoy, **idéntica byte a byte**): `quantity: 3`, sin campo nuevo.
- Línea fraccionaria: `"quantity_milli": 500` (entero 1…100 000 000, **no múltiplo de 1000**) y `"quantity": 0` (centinela). Con centinela, un PC viejo falla *solo esa venta* con «Cada producto debe tener barcode y cantidad positiva» (hoy `item.quantity <= 0`), en vez de interpretar mal la cantidad o tumbar el archivo por un decimal (`quantity: i32` no parsea `0.5`).
- `unit_price`, `discount`, `tax`, `subtotal`: mismos nombres/semántica; `subtotal` = `gross − discount` con el `gross` de §3.1; `sales[].subtotal = Σ gross`.
- `returnReports[].items[]`: opcional `quantity_milli` (mismo patrón, `quantity: 0` centinela); `saleEdits[].sale.items[]`: igual que `sales[].items[]`.
- `advance` entre celulares (`utils/advances.ts`, ítems `{barcode, quantity}`): opcional `quantity_milli`; un celular viejo lee `quantity` = **techo** (aquí SÍ techo, no 0, porque es solo informativo y conservador: resta de más, nunca de menos).
- Reporte de importación del PC: `price_warnings[].quantity`/`units_warnings[].quantity` ganan `quantity_milli` opcional.

**Lectura en el PC:** `effective_milli = quantity_milli (si es entero válido 1..MAX) else quantity*1000`. Un `quantity_milli` mal formado (texto, negativo, 0, decimal, > MAX) **rechaza esa línea/venta** con motivo; no se ignora en silencio (dinero). `quantity_milli` múltiplo de 1000 se acepta como entero.

### 5.2 Matriz de compatibilidad — DECIDIDO
| PC | Celular | Resultado |
|---|---|---|
| viejo (sin la columna ni capacidad) | APK nuevo | Agenda sin `fractionalSales` ⇒ capacidad apagada ⇒ el celular **no emite ni permite** fracciones (campo de cantidad solo entero, aviso «El PC aún no admite fracciones: actualiza el PC» si el vendedor intenta). Inventario sin `fractional` ⇒ nada fraccionable. Se comporta como hoy. |
| nuevo | APK viejo | Ignora `fractional`/`stock_milli`/`currency_decimals`; ve `stock` entero (floor). Vende enteros de una variante «Caja»: **válido** (el PC acepta enteros en cualquier variante). Jornada idéntica a la de hoy. |
| nuevo, capacidad 0 (aún no activada) | APK nuevo | Igual que primera fila. |
| nuevo, capacidad 1 | APK nuevo | Fracciones **solo** si: capacidad=1 **y** el producto del último inventario trae `fractional=1`. Dos candados. |
- **PC se degrada o capacidad pasa a 0 después**: el celular deja de ofrecer fracciones nuevas y **retiene** las ventas fraccionarias ya hechas sin enviarlas (patrón `fiados`: «quedan pendientes en el celular, con su stock descontado, hasta que se encienda») y lo avisa.
- Agenda más vieja no reenciende (regla `updatedAt` vigente).

### 5.3 Rechazos con motivo claro en el PC (texto exacto — PROPUESTA)
- Fracción en variante sin casilla: ««{nombre}» no se vende por fracciones (activa «Caja» en la variante): cantidad {0,5}.» (rechaza esa venta; queda en «Ventas por resolver»; `retryable: true`, el admin puede activar «Caja» y reintentar — no afecta a otras ventas del archivo.)
- Fracción en una presentación: ««{presentación}» solo se vende en cajas enteras.»
- Cantidad fuera de rango/formato: «La cantidad de «{nombre}» no es válida (0,001 a 100 000).»
- Subtotal no cuadra: §3.2 punto 3.
- Importe 0: §3.3.
- El `price_warnings` de precio distinto del inventario sigue siendo aviso, no rechazo.

### 5.4 Idempotencia y fuera de orden
- Claves **sin cambios**: ventas `(device_id, source_sale_id)`; ediciones `(device_id, edit id)` con `revision`; informes por `id`; fiados/abonos por `(device_id, id)`. La cantidad no entra en ninguna clave.
- `received_before` (misma venta reexportada con otro `export_id`) compara líneas guardadas `(variant, quantity, unit_price, discount)`: **cambiar a `quantity_milli`** (si no, dos líneas 0,5 y 0,25 colisionarían por techo=1). Prueba obligatoria.
- Reimportar la misma jornada fraccionaria: 0 movimientos nuevos, 0 stock extra (prueba).
- Fuera de orden: inventario con `snapshot_seq` menor se ignora (H-08); la **validación de la casilla se hace contra la variante del PC al importar**, no contra lo que el celular creía; un inventario viejo en el celular puede dejarlo ofrecer fracciones de una variante cuya casilla se apagó (solo posible si nunca hubo fracciones, §2.1): ese caso se rechaza (§5.3) y se ve.
- Edición que llega antes que su venta: `orphan` como hoy; cada edición lleva la venta completa en el mismo formato.
- Edición `applied` ⇒ el celular deja de restar su Δ; ahora el Δ se guarda en milli (`stock_delta_milli`, §2.3).

---

## 6. Impacto por función

| Función | Qué cambia (archivos principales) |
|---|---|
| **6.1 Devoluciones PC** (`returns/{calc,service,repository,dto,models}.rs`, tabla `sale_return_items`) | `cumulative_share(total, k, q)` y `return_amounts` pasan a `i64` milli (`k`, `q`, `already`). El redondeo por acumulado ya garantiza Σ devoluciones = cobrado. Tope: no devolver más de `sold_milli − ya devuelto`. Reponer stock: `+ quantity_milli`. Validación al devolver 0,25 de 0,5 (caso N). DTO/UI: cantidad con `parseQty` si la variante es «Caja». |
| **6.2 Arrepentimiento/informes** (`seller_reports/{validate,link,money,service,import,validation}.rs`; celular `returnReports.ts`, `ReturnsSection.tsx`) | Ítems con `quantity_milli` opcional; tope por venta y `sold_qty` en milli; D-02 (máximo por línea 10 000 u ⇒ 10 000 000 milli). Mensaje «supera lo vendido de esa venta (quedan 0,25)». Validar sube stock en milli. |
| **6.3 Edición de ventas** (`sale_edits/{parse,apply,diff,import,service}.rs`; celular `saleEdit.ts`, `SaleEditor.tsx`, `mobileDb.ts` ediciones) | Δ de stock por producto en milli (una operación por producto, `Δ>0` salida, `Δ<0` `manual_in`); reemplazo de `sale_items` en el sitio con `quantity_milli`; comparación contra lo ya devuelto en milli; `diff` muestra «0,5 → 0,75». `stock_delta_milli` en el celular. Mismo `line_amount` en ambos lados. |
| **6.4 Fiados/abonos** | Sin cambios de lógica (importes). Prueba: venta fraccionaria con fiado parcial (caso K) y anulación del fiado al editar. |
| **6.5 Anulaciones** (`void_sale`, `sales/repository.rs`) | Reponen `Σ quantity_milli` por línea; efectivo devuelto sin cambios. |
| **6.6 Reportes** (`reports/repository.rs`, `insights`, `dto.rs`; celular `periodReport.ts`, `weekReport.ts`, `liveDay.ts`, `workday.ts`) | Unidades vendidas/stock en milli con formato decimal; valor de inventario (§4.4); margen (§4.5); ranking «más vendidos» ordena por milli; cobertura en días con milli. DTO: campos `*_milli` nuevos, los enteros heredados se conservan. |
| **6.7 CSV/PDF/XLSX** | CSV celular: cantidad como texto con **coma** decimal (`utils/csv.ts` ya cambia `.`→`,` en números; para cantidades usar `formatQty` sin glifo). PDF de factura/jornada (`workdayInvoicePdf.ts`, `PurchasePdfDialog` solo enteros): línea «0,5 × $3.333 = $1.667» usando el `subtotal` guardado, no `precio×cantidad`. XLSX PC (`inventory/export.rs`): stock y columna «Caja». |
| **6.8 Tickets/facturas** (`billing/{ticket,handlers,models}.rs`; `salesHistoryInvoice.ts`) | `format_item_line` hoy hace `unit_price × quantity` (ticket.rs ~273-277): **debe usar `subtotal`/`quantity_milli` guardados**. Cantidad impresa sin glifos. Ticket de venta entera idéntico (prueba de snapshot). |
| **6.9 Exportaciones PC→celular** (`agenda/publish.rs`, `agenda/plan.rs`) | Inventario: §2.2. `plan.rs`/entregas: verificar si manejan `quantity` de pedidos; si sí, solo enteros en v1 (documentar). |
| **6.10 Prueba cruzada de contrato** | Ver §8 paso F-11: vectores compartidos + jornadas generadas por el código TS del celular y consumidas por Rust (patrón `cross_contract_phone.rs`, `tests/data/cross/…`), más jornada vieja intacta y APK anterior (`apk-anterior/`) con PC nuevo. |

---

## 7. Interfaz

### 7.1 Celular
- **Campo de cantidad** (`pages/Sales/Sales.tsx` ~1027-1040, hoy input numérico con − / +): para productos **no** fraccionables o con capacidad apagada, **sin cambios** (entero, `inputMode="numeric"`).
- Para productos `fractional` con capacidad encendida: `<input type="text" inputMode="decimal" autocomplete="off">` (teclado decimal; con `type="number"` el separador depende de la región y a veces no admite coma), valor mostrado con `formatQty`. Mientras se escribe se guarda el **texto**; al perder foco/Enter se parsea con `parseQty` y se muestra normalizado («0.125» → «0,125»). Entrada inválida: borde rojo + mensaje bajo el campo + no cambia la línea (la cantidad previa se conserva).
- **Atajos 1/2, 1/4, 1/8**: tres chips «½», «¼», «⅛» (y «1») bajo el campo, solo en productos fraccionables; **ponen** la cantidad (no suman). Cada toque con feedback (vibración/animación `ActionButton`, regla de feedback del dueño). Son una ayuda: el vendedor igual puede escribir otro número.
- **− / +**: ±1 unidad; si `qty − 1 ≤ 0` el «−» no baja (animación de rechazo) — para quitar se usa el basurero/«0 quita» existente.
- **Visualización**: en pantalla del celular «½», «¼», «⅛», «1½»…, otros «0,375»; en historial, informes, tickets, PDF, CSV y WhatsApp **siempre decimal** («0,5»). Subtotal de línea visible junto al campo («0,5 × $3.333 = $1.667»).
- **Stock**: «Stock: 2,5» para fraccionables; `StockSummaryCards`/lista (I-01/I-02) usan `formatQty(stock_milli)` y etiquetas Agotado/Poco/Disponible en milli. Al superar stock: confirmación con decimales (`oversell.ts`).
- **Errores** (texto exacto, §1.3/§3.3/§5.2): «Escribe una cantidad, por ejemplo 0,5 o 0.125.»; «Máximo 3 decimales: la cantidad mínima es 0,001.»; «Este producto se vende por unidades enteras.»; «Máximo 100.000 por línea.»; «Esa cantidad cuesta menos de $1: sube la cantidad.»; «El PC aún no admite fracciones: actualiza el PC.»; «Stock: 0,25 — ¿vender 0,5?». Todos visibles (no solo toast) y accesibles.
- Teclado: el campo recibe foco tras elegir el producto fraccionable (el vendedor escribe de inmediato).
- Carrito retenido (`heldSales.ts`) y `CartLine` guardan `qty_milli`; al restaurar con capacidad apagada, líneas fraccionarias quedan marcadas «Pendiente: el PC no admite fracciones» y no se pueden cobrar.

### 7.2 PC (solo administración; el PC no vende)
- **Casilla «Caja»** en `VariantForm.tsx` (crear/editar): checkbox con ayuda «Permite vender fracciones (½, ¼, ⅛…) de esta variante. El stock se cuenta con hasta 3 decimales.» Deshabilitada (con motivo) si ya hay fracciones (§2.1). El campo Stock admite decimales solo con la casilla marcada (`parseQty`); si no, entero con mensaje.
- **Inventario/ProductDetail/Kardex/StockBadge/ShortagesPanel**: stock y movimientos con `formatQty`; columna o insignia «Caja».
- **Historial de ventas / detalle**: cantidad con decimales; devolución parcial con campo decimal solo en líneas fraccionarias; mensajes del tope «quedan 0,25».
- **Reportes**: unidades con decimales, valor del inventario sin cambio de método.
- **Importación de jornada**: los rechazos de §5.3 aparecen en «Ventas por resolver» con el texto exacto.
- Todo botón nuevo con `ActionButton/useAction` y feedback; texto en `rem`.

---

## 8. Plan de implementación (pasos pequeños, verificables)

Reglas comunes: preámbulo (semáforo `turno.mjs`, ramas/worktrees propios, commits con las dos líneas de atribución, informe final con resultados leídos de logs). **Cada PR deja el sistema verde y la capacidad en 0.** Ramas sugeridas: `feat/pc-fracc-N`, `feat/movil-fracc-N`.

### Paquete de vectores (paso F-0, antes de todo — coordinador/arquitecto)
`tests/data/cross/fraccion/vectores.json` (copia en ambos repos): `[ {precio_centimas, decimals, texto_cantidad, qty_milli, gross_esperado | error} ]` con la tabla de §9. **Es el contrato ejecutable**: Rust y TS prueban contra el mismo archivo.

| Paso | Qué | Archivos principales | Migración | Pruebas necesarias | Depende de |
|---|---|---|---|---|---|
| **F-1** PC núcleo numérico | `types/quantity.rs`: `parse_qty`, `format_qty`, `line_amount`, constantes; reutiliza `round_ratio_to_currency` | `src-tauri/src/types/{quantity,mod}.rs` | — | Unitarias exhaustivas + vectores (incluye 0,0001, `1.000`, `.5`, máximos, negativo, cero, redondeos half-away, `i128`) | F-0 |
| **F-2** Celular núcleo numérico | `utils/quantity.ts` (`parseQty`, `formatQty`, `lineAmount` con BigInt, `QTY_MAX`) | `src/utils/quantity.ts` (+test) | — | vitest con los mismos vectores; propiedades: `parse(format(x))=x`; sumas exactas | F-0 (paralelo a F-1) |
| **F-3** PC esquema + casilla | Migración 082 (columnas `_milli`, `fractional`, triggers, CHECK, backfill por lotes); `ProductVariant`/DTO/`create_variant`/`update_variant` con `fractional`; regla de apagado; `VariantForm.tsx` + tipos TS + aviso presentación redundante | `migrations/082_*.sql`, `inventory/{models,dto,repository,service}.rs`, `components/inventory/VariantForm.tsx`, `types/index.ts` | **082** | `migration_upgrade` (base 080 con datos; re-ejecución; triggers: escritor viejo en variante normal OK, en «Caja» excepción), `inventory_integration`, vitest formulario | F-1 |
| **F-4** PC stock en milli | `apply_stock_*` con `quantity_milli`; movimientos/kardex; ajustes; conteo físico; import/export XLSX de inventario | `inventory/{repository,service,import,export}.rs`, `stocktake/*` | usa 082 | `inventory_integration`, `stocktake_integration`, nuevas: ajustes fraccionarios, negativo, XLSX con/sin «Caja» | F-3 |
| **F-5** Celular V11 BD | `SCHEMA_V11`, `snapshot_products` y trigger, `PRODUCTS_WITH_STOCK` en milli (incl. presentaciones: `consumed` = `qty_milli*units`), `stock_delta_milli`, `MobileProduct` ampliado, `parseInventorySnapshot` (`fractional`,`stock_milli`,`currency_decimals`), capacidad `fractionalSales` en `pcCapabilities.ts` | `src/db/mobileDb.ts`, `src/utils/{mobileWorkday,pcCapabilities}.ts`, `src/types/workforce.ts` | **V11** | `schemaV11.db.test.ts` (migración V10→V11 con datos, repetida; respaldo V10↔V11), `compat.db.test`, `presentaciones.db.test` con base fraccionaria, `appliedBefore`/`advances` | F-2 (paralelo a F-3/F-4) |
| **F-6** PC importación de jornada + inventario publicado | `WorkdaySaleItem.quantity_milli`; `effective_milli`; `prepare_sale` con `line_amount`; `insert_prepared_sale`; `split_sale_line` para «Caja»; `received_before` en milli; rechazos §5.3; `SnapshotProduct{fractional,stock_milli}` y `currency_decimals`; `frontend utils/workday.ts` (recepción) acepta `quantity_milli` | `sales/workday_import/{schema,mod,snapshot}.rs`, `presentations/calc.rs`, `src/utils/workday.ts` | — | `workday_import_integration` (+casos fraccionarios y rechazos), `cross_contract_phone` (jornada vieja idéntica), `presentations_integration`, idempotencia (reimportar, otro `export_id`), vitest `workday.test.ts` | F-3, F-4 |
| **F-7** PC ediciones y anulación | `sale_edits/{parse,apply,diff,import}`, `void_sale` | `sales/sale_edits/*`, `sales/repository.rs` | — | `sale_edit_integration` (+0,5→0,75; entero→fracción; devolución previa), `sales_void_integration`, `payroll_edit_adjustment_integration` (`base_delta`) | F-6 |
| **F-8** PC devoluciones/informes | `returns/*`, `seller_reports/*`, `validation` | ver §6.1-6.2 | — | `returns_integration`, `return_attribution_integration`, `return_validation_integration`, `seller_reports_integration` (+caso N, tope, acumulado) | F-6 |
| **F-9** PC reportes/tickets/exports | `reports/*`, `insights/*`, `billing/ticket.rs`, `inventory/export.rs` (si no en F-4), `agenda/publish.rs` | ver §6.6-6.9 | — | `reports_integration`, `reports_reconciliation_integration`, `performance.rs` (sin regresión), tests de ticket (entero idéntico, fraccionario correcto) | F-4, F-6 |
| **F-10** Celular lógica de venta | `cart.ts` (`lineAmount`, fusionar por variante), `createSaleNow`, `saleEdit.ts`, `mobileWorkday.ts::toWorkdaySale`, `oversell.ts`, `advances.ts`, `returnReports.ts`, `workday.ts` (validación), `heldSales.ts`; emisión condicionada a capacidad+`fractional` | `src/utils/*`, `src/db/mobileDb.ts` (solo funciones de venta/edición) | — (usa V11) | `cart.test`, `saleEdit.test`, `mobileWorkday.output/compat.test`, `workday.test`, `fiados.db.test` (+fracción), `cobro.db.test`, `viaje.db.test`; capacidad apagada ⇒ rechaza fracción; encendida y sin `fractional` ⇒ rechaza | F-2, F-5 |
| **F-11** Celular interfaz | `Sales.tsx` (campo decimal, chips, errores), `SaleEditor.tsx`, historial, informes, inventario (I-01/I-02), CSV/PDF/WhatsApp | `src/pages/*`, `src/components/*`, `src/utils/{csv,reportExport,workdayInvoicePdf,...}.ts` | — | vitest de componentes (teclado decimal, chips, errores, `aria`); revisión manual en pantalla real (**no automatizable aquí**) | F-10 y que I-01/I-02 estén integrados (mismos archivos de inventario) |
| **F-12** Prueba cruzada y contrato | Generar con el código TS (F-10) jornadas fraccionarias → `tests/data/cross/fraccion/*.json` → `cross_contract_fraccion.rs`; docs `CONTRATO-VENTAS-…` (§0-§9 nuevos), `CONTRATO-CAPACIDADES` (fila `fractionalSales`), `CAJAS-PRESENTACIONES` (relación), `GUIA-PRUEBAS-MANUALES` | `tests/*`, `docs/*` | — | Vectores comunes en ambos lados; jornada vieja y APK anterior intactos; jornada firmada | F-6…F-11 |
| **F-13** Activación | `CAP_FRACTIONAL_SALES = 1`; migración 083 de endurecimiento (quitar el escape de «escritor viejo» del trigger si ya no hay escritores heredados, `NOT NULL`) | `agenda/capabilities.rs`, `migrations/083_*.sql` | **083** | `agenda_integration` (capacidad en toda agenda), suite completa, clippy `--all-targets -D warnings` una vez | todo lo anterior + OK del coordinador |

### Orden para varios agentes sin pisarse
1. **Ola A (paralelo):** F-1 (PC) ‖ F-2 (celular). Archivos nuevos, sin choque.
2. **Ola B (paralelo):** F-3 → F-4 (cadena PC, mismo módulo `inventory`) ‖ F-5 (celular, dueño de `mobileDb.ts` esquema/stock).
3. **Ola C:** F-6 (PC, dueño exclusivo de `workday_import/*`) ‖ F-10 (celular, dueño de funciones de venta; **no** toca el bloque de esquema de F-5: si el mismo agente no lo hace, F-10 espera a que F-5 esté integrado, porque `mobileDb.ts` tiene 2 000 líneas).
4. **Ola D (paralelo, módulos disjuntos tras F-6):** F-7 (`sale_edits`) ‖ F-8 (`returns`, `seller_reports`) ‖ F-9 (`reports`, `billing`) ‖ F-11 (UI celular).
5. **Ola E:** F-12 (cruzada y docs) → F-13 (activación).
- **Propiedad de archivos** (para evitar conflictos): `inventory/repository.rs` = F-3/F-4 secuencial; `workday_import/mod.rs` = solo F-6; `mobileDb.ts` = F-5 luego F-10 (secuencial, no simultáneo); `Sales.tsx` = F-11 tras I-01/I-02.
- **Colisiones con otros ítems del backlog:** U-02/U-03 (081, proveedor↔producto) toca compras y `suppliers/*`: F-9 no debe tocar `supplier_purchases.rs` (compras siguen enteras). I-01/I-02 (inventario del celular) cambia las mismas pantallas que F-11: integrar primero. Migración 081 la toma otro; 082/083 las pide el coordinador antes de F-3 y F-13.
- Suites pesadas por `turno.mjs pesado`, una a la vez; clippy `--all-targets -D warnings` **una vez** al final de cada rama.

### Riesgos y lo que NO se puede garantizar
- **Pantalla real/Android:** teclado decimal (`inputMode="decimal"`) y glifos «½¼⅛» dependen de la fuente/teclado del dispositivo; **no verificable sin celular real**. Los glifos tienen respaldo: si la fuente no los dibuja, se usa el decimal (detección por canvas o lista corta; **PROPUESTA** simple: usar siempre `0,5` + glifo solo en chips).
- **Triggers y `query!`**: `ProductVariant` se mapea con `RETURNING *` y macros `sqlx::query!` verificadas en compilación; añadir columnas obliga a actualizar structs y, si se usa caché offline de sqlx, regenerarla. Riesgo de compilación, no de datos.
- **Decimales de moneda distintos** entre celular y PC (hoy ambos COP/0): se mitiga con `currency_decimals` en el inventario, pero un celular con inventario viejo y PC que cambió decimales rechazaría líneas fraccionarias (visible, no silencioso). Recomendación: bloquear el cambio de `currency_decimals` si ya hay ventas fraccionarias.
- **Redondeo vs. «precio justo»:** el cliente paga el importe redondeado a pesos; sumar fracciones por separado puede diferir $1 de lo «teórico» (se evita fusionando por variante, pero no entre ventas distintas).
- **Lectores heredados:** cualquier consulta nueva que lea `quantity`/`stock` entero verá `techo`/`floor` en variantes «Caja» (sobreestima/subestima < 1 u). Mitigación: trigger que **lanza excepción** al escribir en la columna vieja de una «Caja», pruebas de fracciones en cada módulo y la lista de consumidores de §6. No puedo garantizar haber listado **todos** los consumidores: no leí por completo `stocktake/*`, `suppliers/{restock,shortages,purchase_lists}.rs`, `agenda/plan.rs`, `billing/handlers.rs` ni `deliveries/*`; cada paso debe hacer `grep` de `quantity|stock` en su módulo y dejar el resultado en su informe.
- **Dos celulares vendiendo la misma «caja»:** igual que hoy (cada uno ve su stock; el PC es la verdad y deja negativo con aviso). Con fracciones la sobreventa es más probable; no se evita, se ve.
- **APK viejo con variante «Caja»** muestra stock truncado (2,5 → 2): puede dejar de ofrecer lo último (0,5). Aceptado.
- **Compras fraccionarias, 1/16 (4 decimales) y stock mínimo fraccionario** quedan fuera de v1 (§1.3, §4.1, §4.7).
- **Rendimiento:** columnas `BIGINT` y triggers por fila en `sale_items`/`inventory_movements` añaden costo mínimo por inserción; el backfill por lotes evita bloqueos largos; `performance.rs` debe repetirse (F-9). El celular: `snapshot_products` gana dos columnas, sin impacto con miles de ventas.
- **Migraciones**: 082/083 y V11 son aditivas; no hay reversa automática (como el resto). Recomendar respaldo antes de aplicar 082 en la base real.

---

## 9. Tabla de casos de prueba de dinero (COP, `decimals = 0`, paso = 100 centésimas)

Precios en pesos (en el JSON van ×100). «Esperado» ya está redondeado half-away al peso. Todos deben estar en `vectores.json` y probarse en Rust **y** TS.

| # | Caso | Cálculo | Esperado |
|---|---|---|---|
| A | $1.000 × 0,5 | 1000·500/1000 | **$500** |
| B | $3.333 × 0,125 | 416,625 | **$417** |
| C | $3.333 × 0,5 | 1.666,5 (mitad) | **$1.667** |
| D | $3.333 × 0,25 | 833,25 | **$833** |
| E | $3.333 × 0,375 | 1.249,875 | **$1.250** |
| F | $333 × 0,001 | 0,333 → $0 | **rechazo** «cuesta menos de $1» |
| G | $999 × 0,001 | 0,999 | **$1** |
| H | $10 × 0,05 | 0,5 (mitad) | **$1** |
| I | $2.500 × 2 (entero) / precio 333 centésimas × 2 | sin redondeo | **$5.000** / 666 centésimas (idéntico a hoy) |
| J | Texto «0,0001» | 4 decimales | **error** «Máximo 3 decimales» |
| K | Texto «0.125», «0,125», «.125», «0,1250» | → 125 | **125** milli (los cuatro) |
| L | Texto «1.000», «1,5,2», «1e2», «-1», «0», «», «1/2» | | «1.000»=**1000** milli; los demás **error** |
| M | Cantidad 100 000 / 100 000,001 | | **aceptada** / **rechazada** |
| N | Variante sin «Caja», cantidad 0,5 | | **rechazo** «se vende por unidades enteras» (celular) y «no se vende por fracciones» (PC) |
| O | **Venta con IVA 19 % incluido**: 0,5×$3.333 ($1.667) + 2×$1.000 ($2.000) = **$3.667** | `tax_included_in(366700,1900,0)` = 58.548,74 centésimas → $585 | IVA **$585**; reparto por línea: $266 + $319 = $585 |
| P | **Fiado parcial** de O: paga $2.000 efectivo, fía $1.667 | 2.000 + 1.667 | = **$3.667** ✓; con otro reparto que no sume ⇒ «Los pagos no suman el total» |
| Q | **Descuento**: línea 0,5×$3.333 = $1.667, descuento de línea $167 | | neto **$1.500**; descuento mayor a $1.667 ⇒ rechazo |
| R | **Descuento global** $100 sobre O | reparto proporcional en centésimas (`allocate_proportionally`, 10.000 sobre pesos 166.700 / 200.000) | 4.545,9 y 5.454,1 ⇒ resto al mayor residuo ⇒ **4.546 y 5.454 centésimas** ($45,46 y $54,54; suman 10.000 exactos); total **$3.567** |
| S | **Edición**: 0,5 → 0,75 de $3.333 | 333300·750/1000 = 249.975 → $2.500 | línea **$2.500**; Δ importe **+$833**; Δ stock **−0,250** (una sola salida de 250 milli); `base_delta` nómina **+$833** |
| T | Edición: 0,5 → 0,25 | → $833 | Δ importe **−$834**; Δ stock **+0,250** (`manual_in`) |
| U | **Devolución** 0,25 de venta 0,5 de $3.333 (neto $1.667, Q=500 milli) | f(250)=round(1.667·250/500)=833,5 | **$834**; segunda devolución de 0,25: f(500)−f(250) = **$833**; Σ = **$1.667** ✓ |
| V | Devolución 0,3 tras haber devuelto 0,25 de una venta de 0,5 | 0,55 > 0,5 | **rechazo** «supera lo vendido (quedan 0,25)» |
| W | IVA devuelto proporcional: línea con IVA $266, devolver 0,25 de 0,5 | 26.600·250/500 | IVA devuelto **$133**, ≤ valor devuelto |
| X | **Stock**: 1,000 → vende 0,5 → 0,5 → vende 0,5 → 0 → vende 0,001 | | 0,500; 0,000; **−0,001** solo con `allow_negative` o venta ya ocurrida (ruta) con aviso |
| Y | Anular venta de 0,5 | | stock **+0,5**; efectivo devuelto = suma de pagos `cash` (sin cambio) |
| Z | **Carrito**: escanear 0,5 y luego otro 0,5 de $3.333 | fusiona → 1,000 | **$3.333** (no $3.334) |
| AA | **Presentación**: 2 × «caja de 6» de una variante «Caja» con stock 14,5 | −12.000 milli | stock **2,5**; cajas visibles = floor(2,5/6)=**0** |
| AB | **Valor inventario**: stock 2,5 × costo $1.200 | 2.500·120000/1000 = 300.000 centésimas | **$3.000** (igual para stock entero 3 × $1.200 = $3.600) |
| AC | **Margen**: venta 0,5 de $3.333 ($1.667), costo unitario $2.000 | costo 2.000·500/1000 | costo **$1.000**; margen **$667** |
| AD | **Comisión**: venta O total $3.667 con la tasa vigente | regla actual sobre total | = `round(3.667·tasa)` por la regla ya existente; **igual** que si la venta hubiese sido entera de $3.667 |
| AE | **Jornada vieja** (solo enteros, sin campos nuevos) contra PC nuevo | | importa **idéntica**, mismos totales y movimientos |
| AF | **Fracción con capacidad 0** (celular) | | no se emite ni permite; con venta ya hecha ⇒ queda pendiente |
| AG | **Reimportar** la misma jornada fraccionaria / con otro `export_id` | | 0 ventas, 0 movimientos nuevos (`received_before` en milli) |
| AH | `decimals = 2`: $3,33 × 0,125 (precio 333 centésimas) | 41,625 → 42 centésimas | **$0,42** (paso 1 centésima) |

(Cálculos O y R verificados a mano: 366.700×1.900 = 696.730.000; ÷ 11.900 = 58.548,74.)

---

## 10. Resumen de decisiones por estado

**DECIDIDO:** casilla «Caja» por variante; cantidad escrita por el vendedor con coma o punto; precio proporcional; enteros intactos; cantidad en milésimas enteras (3 decimales) y sin flotantes; `quantity_milli` entero en JSON con `quantity: 0` centinela; capacidad `fractionalSales` + candado `fractional` del inventario; el PC valida y rechaza con motivo; aditivo, `schema_version` 1; claves de idempotencia sin cambio; IVA/comisión/nómina no cambian de lógica (solo importes); celular V11 y PC 082 (083 reservada); línea entera idéntica a hoy; presentaciones enteras y coexistentes.

**PROPUESTA (confirmar):** nombre interno `fractional`; trigger de doble columna y excepción en escritores viejos; bloqueo de apagar «Caja» si ya hay fracciones; `stock_min` entero; compras al proveedor en enteros en v1; rechazo (no redondeo) de >3 decimales y de importes de $0; `currency_decimals` en el inventario; glifos solo en pantalla del celular; chips ½ ¼ ⅛ que «ponen» la cantidad; techo en `advances`; fusión de líneas por variante antes de redondear; bloqueo de cambio de decimales con ventas fraccionarias; XLSX con columna «Caja».

**No verificado por mí (solo lectura):** no compilé ni ejecuté pruebas; no vi pantallas ni Android; no leí por completo los módulos listados en §8 «Riesgos»; el número de migración 082/083 depende de que el coordinador lo reserve.

---

## 11. DECISIONES DEL COORDINADOR (2026-12-23, por defecto; el usuario puede cambiarlas)

Todas las **PROPUESTA (confirmar)** de §10 quedan ACEPTADAS tal como están escritas: nombre `fractional`; trigger de doble columna con excepción para escritores viejos sobre variantes «Caja»; bloqueo de apagar «Caja» si ya hay ventas/stock fraccionarios; `stock_min` entero; compras al proveedor en enteros en la v1; rechazo (no redondeo) de más de 3 decimales y de importes de $0; `currency_decimals` en la raíz del inventario.
**Migraciones reservadas:** 081 = proveedor↔producto (agente `feat/pc-proveedor-productos`); **082 = casilla `fractional` y columnas `_milli` (F-3)**; **083 = endurecimiento final (F-13)**; 084 = código automático de presentaciones (U-04) si necesita migración; 085+ = coherencia de «inactivo» (INV-xx). Celular: **V11** = F-5.
**Reglas de ejecución:** cada paso deja el sistema verde y la capacidad `fractionalSales` en 0 hasta F-13; la activación (F-13) la autoriza el coordinador tras la prueba cruzada y la suite completa. F-11 (interfaz del celular) espera a que I-01/I-02 estén integrados; F-9 no toca `supplier_purchases.rs` (compras enteras) y F-3/F-4 esperan a que 081 esté integrado si tocan `suppliers/*`.
