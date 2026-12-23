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
