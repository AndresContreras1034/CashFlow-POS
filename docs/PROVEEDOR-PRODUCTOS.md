# Proveedor ↔ producto, quitar filas e importación inicial (U-02, U-03, F-02)

Migración **081**. Rama `feat/pc-proveedor-productos`.

## Modelo

* **No se creó otra tabla.** El vínculo ya existía desde la migración 032: `supplier_variants`
  (clave única `(supplier_id, variant_id)`, costo habitual opcional `last_cost`, `supplier_sku`,
  `is_preferred`). Un producto puede tener **varios proveedores** y un proveedor varios productos.
  El vínculo es por **variante** (la unidad que se compra y se cuenta en el stock); «producto» en la
  pantalla es una variante.
* **Migración 081** (aditiva, re-ejecutable, no modifica compras, stock ni costos):
  1. Rellena `supplier_variants` con lo que cada proveedor ya nos facturó en compras **confirmadas**
     (así la nueva regla no bloquea a un proveedor con historial; las bonificaciones —costo 0— vinculaban
     antes solo si había costo, por eso se rellenan aquí). `last_cost` = costo por unidad de su última
     compra confirmada con importe > 0 (`NULL` si solo hubo bonificaciones). Los vínculos que ya existían
     **no se tocan** (`ON CONFLICT DO NOTHING`). Las compras anuladas no vinculan.
  2. Índice por `lower(btrim(sku))` para la búsqueda por código de la importación.

## Regla de compra (vive en Rust)

`create_supplier_purchase` rechaza **toda** la compra si alguna línea usa un producto que no está
vinculado al proveedor, con un mensaje que nombra los productos (hasta 5 y «y N más») y dice cómo
arreglarlo (Proveedores → Productos → Asignar productos, o quitarlo de la compra). Detalles:

* La comprobación ocurre dentro de la transacción, **antes** de insertar nada, con
  `FOR KEY SHARE` sobre los vínculos: nadie puede desvincular mientras se registra, y no choca con la
  actualización del costo habitual (no hay interbloqueo entre dos compras al mismo proveedor).
* Un rechazo no escribe nada ni «quema» la clave de idempotencia: se vincula y se reintenta con la
  misma clave.
* Aplica también a líneas en bonificación (costo 0) y a compras pendientes (deuda).
* **No aplica a:** anular una compra (no exige vínculo, se pueda desvincular después), ni a la recepción
  de listas de compra de «Reabastecimiento» (`receive_purchase_list`), que ya vincula al recibir. Si se
  quiere la misma regla ahí, es un cambio aparte.
* `search_purchase_variants` acepta `supplier_id` (opcional): con proveedor devuelve **solo** productos
  vinculados; sin él, todo el inventario (compatibilidad). `list_supplier_purchase_catalog` ya devolvía solo
  los vinculados activos.

## Interfaz (formulario de compra reutilizable)

`SupplierPurchaseDialog` (usado en Proveedores → «Nueva compra» y en Inventario → «Entrada por proveedor»)
recibe el **proveedor como parámetro**: `initialSupplierId` y `lockSupplier` (fijo, no se cambia). Para la
segunda entrada desde Inventario (U-01) basta pasar esas dos propiedades y `mode`.

* Lista precargada y selector «Agregar otro producto de este proveedor»: solo productos vinculados.
* Botón **«Vincular un producto a este proveedor»**: abre el selector «Asignar productos» (búsqueda por
  nombre, marca, SKU o código, selección múltiple), crea los vínculos y **agrega esos productos** a la compra.
* En la factura normal el proveedor se bloquea mientras haya filas (las filas son de ese proveedor).

## F-02 · Quitar una fila

* ✕ «Quitar» en **todas** las filas (también las del catálogo). Solo local: no toca stock ni deudas
  hasta confirmar. Recalcula total y validación; lo quitado no se envía.
* «Tiene datos» = la persona tecleó una cantidad o un costo > 0 (lo precargado no cuenta, `row.edited`).
  Con datos: confirmación breve en la misma fila («¿Quitar «X»? Sí, quitar / No», se cierra sola a los 6 s).
  Sin datos o en 0: directo.
* Feedback: sonido de confirmación y aviso «✕ «X» quitado de la compra (aún no se registró nada)
  [Deshacer]» (8 s). Deshacer reinserta la fila en su sitio salvo que ya se haya vuelto a agregar.
* El producto quitado vuelve a aparecer en la búsqueda («ya agregado» desaparece) y se puede agregar otra vez.

## U-03 · Importar proveedores

Proveedores → **Importar proveedores** (texto pegado o archivo CSV/TXT).

* Formato por defecto: `proveedor,telefono,producto_codigo`. Encabezado opcional (si está, se aceptan
  también `nombre`, `celular`, `codigo`, `sku`…). Separador coma, punto y coma o tabulador (se detecta);
  comillas dobles para nombres con coma; BOM y líneas en blanco se ignoran. Varios códigos en una celda
  con `|`. Tope: 2000 filas / 1 MB por importación.
* `producto_codigo` = SKU o código de barras **exacto** de la variante (sin distinguir mayúsculas). Si el
  código coincide con más de una variante, es error (se pide el exacto). No se resuelven códigos de
  presentaciones (cajas).
* **Vista previa** (no escribe): por fila, proveedor nuevo / ya existe / desactivado, vínculo nuevo / ya
  vinculado / repetido, y el motivo de cada error con su número de línea. Resumen con totales.
* **Aplicar** = una sola transacción con bloqueo `pg_advisory_xact_lock`: **todo o nada**. Si hay una sola fila
  con error no se aplica nada y se devuelven los errores. Dos importaciones simultáneas se turnan.
* **Idempotente:** proveedores por nombre (sin mayúsculas ni espacios de más; mismo índice único de siempre)
  y vínculos por `(proveedor, variante)`. Repetir el lote crea 0 y omite todo.
* **Un proveedor que ya existe no se modifica** (ni teléfono ni datos): solo recibe vínculos. Uno
  desactivado es error de fila («reactívalo antes»).
* Resultado visible: «Proveedores: N creados, M omitidos · Vínculos: N creados, M omitidos», más un evento de
  auditoría `import_suppliers`.

En la ficha del proveedor, pestaña Productos: **«Asignar productos»** (antes «Enlazar productos»), con
selección múltiple y búsqueda.

## Decisiones por defecto (a confirmar con el dueño)

1. Vínculo por variante, varios proveedores por producto (sí).
2. Toda compra a proveedor exige vínculo; el celular no se ve afectado (no viaja nada nuevo en el contrato JSON).
3. Compras históricas nunca cambian; la 081 solo agrega vínculos derivados de ellas.
4. Importación atómica por lote (una fila mala bloquea todo); un proveedor existente no se edita.
5. Costo habitual por proveedor = `last_cost` (se actualiza solo al comprar con importe > 0); la importación no lo fija.
6. No se agregó asistente «por categoría o marca» (el selector «Asignar productos» ya filtra por categoría y
   selecciona toda la búsqueda).

## Pruebas

* Rust: `tests/supplier_products_integration.rs` (vincular, duplicado, varios proveedores, compra OK / rechazada
  sin efectos / mezcla / reintento con misma clave, desvincular + anular, búsqueda filtrada, vista previa,
  aplicar, idempotencia, lote con filas malas, ambiguos/inactivos, repetidos, importaciones simultáneas,
  compras históricas sin cambio), `tests/migration_upgrade.rs` (081 sobre base con datos y vacía, re-ejecución),
  pruebas unitarias del lector de texto (`import.rs`) y del mensaje (`supplier_purchases.rs`).
  `tests/supplier_purchases_integration.rs` se adaptó: sus ayudantes vinculan proveedores y productos entre sí.
* TS: `supplierPurchase.test.ts` (quitar/deshacer/total), `supplierImport.test.ts`, `PurchaseRemove.test.tsx`,
  `suppliers.service.test.ts`, `supplierPurchases.service.test.ts`.
