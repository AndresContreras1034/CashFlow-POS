# Barrido de UI del PC — 2026-12-22 (rama feat/pc-ui)

**Alcance real:** revisión ESTÁTICA del código (CSS/TSX). No se abrió la app ni se tomaron capturas por resolución; nada de esto está visto en pantalla real.

## Causa del problema de “tamaño de letra = resolución”
`src/utils/typography.ts` aplicaba `zoom` (1.3, 1.15, 0.9) en `<html>`, escalando TODO el lienzo (px fijos de contenedores, imágenes, iconos), y el CSS compensaba con `calc(100vh / var(--ui-zoom, 1))`.

## Corregido (commit “el tamaño de letra cambia solo el texto…”)
- `applyFontScaleStyle` ya no usa `zoom` ni `--ui-zoom`: fija `font-size: 90/115/130 %` en `<html>` (Normal = sin propiedad) y limpia restos del zoom anterior.
- 808 declaraciones `font-size` (74 archivos CSS), las variables `--text-xs…2xl` y `font: Npx var(...)` pasaron de px a rem (px/16). Con Normal el resultado es idéntico al anterior.
- Pruebas de `typography.test.ts` actualizadas (+ una que recorre todos los tamaños y exige que no haya `zoom`).

## Corregido (commit de notificaciones)
- `Notifications.tsx`: además del fondo oscuro, un `pointerdown` global fuera del panel lo cierra; Escape ya existía y se conserva.

## Hallazgos pendientes (no triviales / no se tocaron)
1. **~26 usos de `calc(Nvh / var(--ui-zoom, 1))`** (AppLayout, Sidebar, Modal, tour, training, SalesHistory, etc.): ahora `--ui-zoom` nunca se define, así que valen 1 y son inofensivos, pero son código muerto; limpiar en una pasada aparte.
2. **Contenedores con ancho fijo en px y texto que ahora crece** (riesgo de desbordes/recortes en “Grande” y “Muy grande”): `--sidebar-width` 220/190px (etiquetas ya tienen ellipsis), `.shortages-qty` 84px, `.supplier-purchase-qty/cost` 90/130px, `.audit-col-time` 84px, `.sales-table td:last-child` 50px, `.cell-actions` 40px, `.team-day`/`.team-avatar` alturas fijas. Recomendación: pasar a rem o `min-width` con `ch`.
3. **Tablas con `min-width` alto** (PurchasePanel 870px, ProductsTab 720px, PurchaseItemPicker 720px, SupplierLinkPicker 720px, ReceiveDialog 690px, ReportsComponents 620px): con ventana pequeña (<1000px) dependen de scroll horizontal; revisar visualmente.
4. **Texto en gráficos (Recharts)** `fontSize: 11` en InventoryTab/PayablesTab/ProductsTab y emojis de 32/36 en Inventory/ProductDetail: son números fijos de SVG/inline, no siguen el tamaño de letra. Aceptable, pero inconsistente.
5. **`font-size: clamp(..., calc(Nvw / var(--ui-zoom,1)), ...)`** en Reports/PayablesTab: ahora con rem; dependen del ancho de ventana, no del tamaño de letra elegido.
6. Ventana por defecto 1280×800 (tauri.conf.json) sin `minWidth`/`minHeight` configurados: la ventana puede achicarse más que lo que las tablas anteriores soportan.
7. **PDFs** (`workdayInvoicePdf.ts`, `PurchasePdfDialog.tsx`) usan pt de jsPDF: no dependen del ajuste (correcto).

## Casos a ver en pantalla (pendiente del usuario)
Cada tamaño (Pequeño/Normal/Grande/Muy grande) × ventana 1024×600, 1280×800 y 1920×1080 en: Caja/Ventas, Inventario, Proveedores (compras), Reportes, Trabajadores, Auditoría, Configuración (Tipografía), modales y el tour.

---

# Segunda pasada — 2026-12-23 (rama feat/pc-ui2)

**Alcance real: igual que la primera, solo código estático + pruebas automáticas. NO se abrió la app ni se vio ninguna pantalla en Normal, Grande ni Muy grande.**

## Hecho
1. **Código muerto `--ui-zoom`**: los 27 `calc(X / var(--ui-zoom, 1))` (20 archivos CSS + `AppContext.tsx`) pasaron a `X`. Comprobado: `typography.ts` solo hace `removeProperty('--ui-zoom')`, nadie la define, valía 1. Resultado idéntico.
2. **Anchos en px → rem** (÷16, idéntico a Normal; crece con el tamaño de letra) en 52 CSS: `width/min-width/max-width/flex-basis` ≥ 40 px y columnas de `grid-template-columns` ≥ 28 px. Incluye `.shortages-qty`, `.supplier-purchase-qty/cost`, `.audit-col-time`, TeamCards, DailySales, Workers, Reports, Audit, Customers, Settings, Tour/Training, etc.
3. **`height:` fijo ≥ 28 px → rem** (avatares, `.team-*`, cajas de gráficos, rutas), para que no queden anchos en rem con alto en px. Los `min-height`/`max-height` (que crecen/hacen scroll) se dejaron en px.
4. **Tablas anchas**: los `min-width` 620–870 px ahora son rem (PurchasePanel 54.4rem, ProductsTab/PurchaseItemPicker/SupplierLinkPicker 45rem, ReceiveDialog 43rem, SalesHistory 47.5rem, heatmap 38.75rem). Verificado que cada una ya tiene contenedor con `overflow-x:auto` (purchase-table-wrap, reports-table wrapper, picker/receive wraps, sales-history-card).
5. **Gráficos Recharts**: tick `fontSize` 11 → `'0.6875rem'`; `width` de YAxis y de los 2 gráficos de ventas/trabajadores pasa por `remScale()` (`src/utils/remScale.ts`, lee el font-size de `<html>`). Emojis 📦 de Inventory/ProductDetail: 36/32 → 2.25/2rem.
6. **Guardia anti-regresión** `src/utils/cssGuard.test.ts`: recorre todos los `.css` y falla si hay `font-size` en px, anchos ≥ 40 px / columnas ≥ 28 px / `height` ≥ 28 px en px, o `--ui-zoom`. Lista `ALLOWED` vacía (permite excepciones con motivo). Al primer pase encontró 5 `font-size` en px que la pasada 1 había dejado en `Fiados.css`; corregidos.

## NO tocado
- **`src-tauri/tauri.conf.json`** (del dueño). **Recomendación para el dueño:** añadir `minWidth: 1024` y `minHeight: 700` (ventana por defecto 1280×800). Motivo: con la barra lateral (~13.75 rem) y tarjetas en rejilla, por debajo de ~1000 px de ancho las tablas dependen de scroll horizontal y en “Muy grande” (130 %) 1024 px equivalen a unos 790 px de “Normal”; 700 de alto evita que los modales (`max-height: 90vh`) queden sin espacio útil. Si la prueba en pantalla muestra que 1024×700 aún aprieta en Muy grande, subir a 1100×720.
- Los `min-height`/`max-height` en px, iconos/puntos/barras < 40 px (solo decorativos), `@media (max-width: …px)` (puntos de corte de ventana, deben seguir en px) y el heatmap `minmax(18px, …)` (celdas, no texto).
- Los PDFs (pt de jsPDF) siguen sin depender del ajuste.
- `remScale` se evalúa al renderizar: si cambias el tamaño de letra con un gráfico ya montado, el ancho del eje se actualiza en el siguiente render (no se probó si Recharts lo redibuja solo).

## Pendiente de ver EN PANTALLA REAL (no visto)
Tamaños Pequeño/Normal/Grande/Muy grande × ventanas 1024×700, 1280×800, 1920×1080, por prioridad: Ventas del día, Informes (todas las pestañas + gráficos y etiquetas del eje Y), Deudas/Fiados, Inventario, Nómina/Trabajadores, Compras a proveedores (PurchasePanel + SupplierPurchaseDialog), bandejas SaleEditsPanel y SellerReportsPanel, modales, tour. Riesgos visuales probables: modales/columnas que ahora crecen con el texto y empujan a scroll horizontal en 1024; avatares/cajas con alto y ancho en rem que se vean grandes en Muy grande; etiquetas de eje Y de gráficos recortadas si Recharts no recalcula.
