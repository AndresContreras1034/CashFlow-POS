# Contrato PC ↔ celular: identidad de venta, cobro simplificado, devoluciones atribuidas y capacidades

Todo es **aditivo**: ningún campo existente cambia ni se vuelve obligatorio. `schema_version` sigue en 1 y la firma
de la jornada cubre todo el `payload`. Importes en **centésimas** (enteros), sin IVA (el servidor calcula el IVA
incluido; el `tax` del archivo es informativo). Complementa a `CONTRATO-DEVOLUCIONES-FIADO.md` (no lo edita).

Estado de implementación en el PC (ramas `feat/pc-p0`, `feat/pc-p2` y `feat/pc-p3`, migraciones **076** y **077**; P3 no añadió migración):

| Parte | Estado en el PC | Capacidad |
|---|---|---|
| Fiados / venta mixta (`creditSales`) | **Implementado** (072 + importador) | `fiados` = **1** |
| `local_id`, `payments[].declared`, pago sin método (§1, §2) | **Guardado** (P0) | — (el PC viejo los ignora sin error) |
| Informes `regret` y atribución a venta (§4) | **Implementado** (P0 guarda; P2 vincula, aplica el tope por venta, devuelve `returnValidations` extendido y rechazos de importación, bandeja y «Vincular a venta…») | `regret` = **1**, `returnAttribution` = **1** |
| Ediciones de ventas (`saleEdits`, §5) | **Implementado** (P3): importa, aplica con Δ exacto, «en revisión» para el administrador, y publica `saleEditDecisions` | `saleEdits` = **1** |

## 0. Capacidades: qué entiende el PC (PC → celular)

El PC publica el objeto `capabilities` en el `agenda.json` de **cada trabajador activo** (también si no tiene
tareas ni entregas), junto a `version`, `workerId`, `role`, `updatedAt` y `weeks`:

```json
{
  "version": 1,
  "workerId": "V003",
  "role": "seller",
  "updatedAt": "2026-12-23T08:00:00Z",
  "weeks": { "1": [], "2": [], "3": [], "4": [], "5": [], "6": [], "7": [] },
  "capabilities": { "fiados": 1, "saleEdits": 1, "returnAttribution": 1, "regret": 1 }
}
```

- Cada valor es el entero `1` (encendido) o `0` (apagado). Campo ausente = PC viejo = todo apagado. El celular ignora
  claves que no conoce (se pueden añadir capacidades sin romper celulares viejos). Formato completo y comportamiento
  del celular: `docs/CONTRATO-CAPACIDADES.md` del celular.
- Fuente única en el PC: `src-tauri/src/modules/agenda/capabilities.rs`. **Una constante por capacidad**
  (`CAP_FIADOS`, `CAP_SALE_EDITS`, `CAP_RETURN_ATTRIBUTION`, `CAP_REGRET`) y una función `current()`. P2 dejó
  `CAP_RETURN_ATTRIBUTION` y `CAP_REGRET` en 1; P3 dejó `CAP_SALE_EDITS` en 1. **Solo se pone en 1 cuando el
  PC ya cumple lo que promete** (tabla de la sección anterior y `CONTRATO-CAPACIDADES.md`).
- La capacidad va solo en la agenda (el medio que el celular ya lee por Drive y por relé); no se duplica en la
  configuración `Configuracion_*.json`.
- Cambiar una capacidad cambia la huella del archivo y se republica sola en la siguiente publicación.

### `fiados` = 1: qué garantiza hoy

- `creditSales[]` se importa; una venta con `payments` que suman **menos** que el total se acepta si
  `creditSales[].saleId` cubre la diferencia (pagado + fiado = total). Lo valida el frontend de recepción
  (`src/utils/workday.ts`) y el importador Rust (`workday_import/mod.rs`, `prepare_sale`).
- Idempotente por `(device_id, creditSales.id)`: reimportar la misma jornada o el mismo fiado no duplica.
- Pruebas: `fiados_integration`, `workday_import_integration` (§7).

## 1. Identidad estable de la venta (celular → PC)

Cada venta exportada puede llevar:

```json
{ "id": "sale-shift-andres-20261222-104500-120", "local_id": 120, "invoice": "ANDRES-20261222-120" }
```

- `local_id`: número local de la venta en el celular (`sales.id` de SQLite), entero ≥ 1, estable aunque cambie la hora
  del cierre. El `id` exportado **no** es estable (lleva el sello de cierre) y no sirve para enlazar.
- El PC lo guarda en `imported_workday_sales.source_local_id` (índice `(device_id, source_local_id)`).
- **Jornada vieja (sin `local_id`)**: el PC deduce el número del sufijo numérico del `id` (`…-120` → 120), igual que el
  relleno de la migración 076 para las ventas ya importadas. Si el `id` no termina en `-<dígitos>` (1–15) queda `NULL`.
- Tolerante: un `local_id` que no sea un entero ≥ 1 (texto, negativo, decimal) se ignora y **no** rechaza la venta.
- Enlace: `WHERE device_id = $1 AND source_local_id = $2`. Si el celular se reinstala sin respaldo los números reinician;
  por eso las devoluciones y ediciones envían además `saleCreatedAt`/`saleTotal` para comprobar coherencia (§4, §5).

## 2. Cobro simplificado: «Pagado» y «Fiado»

Solo hay dos formas: **Pagado** y **Fiado** (mixto = Fiado con «pagó ahora»). El monto cobrado viaja como un pago
`cash` marcado `declared:false` («método no declarado»).

```json
{
  "sales": [{
    "id": "sale-shift-andres-20261222-104500-120", "local_id": 120,
    "invoice": "ANDRES-20261222-120", "visit_id": "v-3", "customer_key": "TDA:12",
    "created_at": "2026-12-22T11:20:00-05:00", "observations": null, "status": "completed",
    "subtotal": 15000000, "discount": 0, "tax": 0, "total": 15000000,
    "items": [{ "barcode": "7700000000043", "name": "Gomitas 80 g", "quantity": 50,
                "unit_price": 300000, "discount": 0, "tax": 0, "subtotal": 15000000 }],
    "payments": [{ "method": "cash", "amount": 10000000, "declared": false }]
  }],
  "creditSales": [{
    "id": "c0a8d4f2-6e2b-4b3e-9f10-0a1b2c3d4e5f",
    "saleId": "sale-shift-andres-20261222-104500-120",
    "storeId": "TDA:12", "storeName": "La Esquina",
    "date": "2026-12-22", "dueDate": "2026-12-29", "amount": 5000000, "note": null
  }]
}
```

Reglas:

- **pagado + fiado = total** por venta (`creditSales[].saleId` = `sales[].id`). Varios `creditSales` de la misma venta se
  suman. Una venta toda fiada va con `"payments": []` y `creditSales[].amount` = total. Una venta toda pagada no lleva
  `creditSales`. Sin pagos y sin fiado, o con una suma distinta del total, la venta se rechaza («Los pagos no suman el
  total de la venta»); las demás ventas del archivo entran. (Ver H-01 de la auditoría: antes el frontend invalidaba la
  jornada entera.)
- `payments[].declared`: opcional. `false` = el método no se pidió. El PC guarda `sale_payments.method = 'cash'` y
  **`method_source = 'default'`**; ausente, `true` o ilegible = `'explicit'` (el vendedor eligió el método, como siempre).
  Los informes por método (paso P1) muestran lo `default` aparte como **«Pagado (sin método)»**, para no contaminar
  «Efectivo».
- **Pago sin método tolerado**: `{"amount": 10000000}` o `{"method": null, ...}` se acepta y se guarda igual que
  `declared:false` (efectivo, `method_source='default'`). Un método que no sea `cash|card|transfer` **sí** invalida esa venta.
- La comisión sigue siendo sobre el total vendido (incluye lo fiado).
- Un celular viejo que mande la venta mixta a un PC **sin** `fiados` la vería rechazada: por eso el celular solo emite
  lo que `capabilities.fiados` declara (§0).

### Ejemplos mínimos

Venta toda pagada, sin método:

```json
{ "id": "sale-s-121", "local_id": 121, "total": 15000000, "payments": [{ "method": "cash", "amount": 15000000, "declared": false }] }
```

Venta toda fiada:

```json
{ "id": "sale-s-122", "local_id": 122, "total": 15000000, "payments": [] }
```
con `"creditSales": [{ "id": "c-122", "saleId": "sale-s-122", "storeName": "La Esquina", "date": "2026-12-22", "amount": 15000000 }]`.

Jornada vieja: sin `local_id`, con `{"method":"cash","amount":…}` → se importa igual que siempre (`method_source='explicit'`).

## 3. Resumen de campos (todos opcionales)

| Dirección | Dónde | Campo | Estado en el PC (P0) |
|---|---|---|---|
| móvil→PC | `sales[]` | `local_id` | guardado |
| móvil→PC | `sales[].payments[]` | `declared:false`, `method` ausente | guardado como `method_source='default'` |
| móvil→PC | `returnReports[]` | `reason:"regret"`, `kind`, `saleLocalId`, `saleInvoice`, `saleCreatedAt`, `saleTotal` | guardado (§4) |
| móvil→PC | `sales[]` | `edit{…}` | **registrado** como «Editada» (P3, §5.1) |
| móvil→PC | raíz | `saleEdits[]` | **aplicado o en revisión** (P3, §5) |
| PC→móvil | `agenda.json` | `capabilities` | **publicado** (§0) |
| PC→móvil | `agenda.json.returnValidations[]` | `saleLocalId`, `link`, `moneyReturned`, `origin` | **publicado** (P2, §4.1) |
| PC→móvil | `agenda.json` | `saleEditDecisions[]` | **publicado** (P3, §5.3) |

## 4. Devoluciones atribuidas a una venta y arrepentimiento (celular → PC)

`returnReports[]` (ya existente, migración 067/073) gana campos opcionales:

```json
{
  "id": "6f1c0c3e-9d1e-4c0b-8a2f-1b5a7c0d9e11",
  "reportDate": "2026-12-22",
  "storeId": "TDA:12", "storeName": "La Esquina",
  "reason": "regret",
  "kind": "regret",
  "note": "Se arrepintió de las gomitas",
  "items": [{ "productId": "7700000000043", "name": "Gomitas 80 g", "quantity": 2 }],
  "saleLocalId": 118,
  "saleInvoice": "ANDRES-20261222-118",
  "saleCreatedAt": "2026-12-22T09:41:07-05:00",
  "saleTotal": 15000000,
  "createdAt": "2026-12-22T16:02:00-05:00"
}
```

- `reason` admite ahora `regret` («Se arrepintió») además de `damaged|expired|order_error|store_closed|other`.
- `kind`: `return` | `regret`. Ausente o ilegible = `return`; con `reason:"regret"` siempre queda `regret`.
- `saleLocalId` (entero ≥ 1) apunta a `sales[].local_id` de **la misma instalación del celular**. `saleInvoice`,
  `saleCreatedAt` (RFC 3339), `saleTotal` (≥ 0) son para mostrar y comprobar coherencia. Ausente = «Sin venta registrada».
- **Tolerante**: cualquiera de esos campos mal formado se ignora; nunca rechaza el informe ni la jornada.
- Qué guarda el PC (077): `seller_return_reports.kind`, `sale_local_id`, `sale_invoice`, `sale_created_at`, `sale_total`
  y `sale_link` = `pending` si trae `saleLocalId`, `none` si no.
- Un informe viejo (sin esos campos) se guarda como antes: `kind='return'`, `sale_link='none'`. Se valida igual que
  antes: sin venta no hay tope ni confirmación.
- **Mientras `returnAttribution`/`regret` valgan 0** el celular no debe emitir estos campos: un PC con P0 los guarda,
  pero sin enlace ni validación por venta.

### 4.0 Vinculación y validación en el PC (P2)

- **Vinculación** (`seller_reports/link.rs`): se busca `imported_workday_sales(device_id, source_local_id = saleLocalId)`.
  - No hay venta → `pending`. Se reintenta al final de **cada** importación de jornada de ese celular y al abrir la
    bandeja. Un informe `pending` de más de **30 días** pasa a `none` («venta no encontrada»).
  - Hay venta y cuadra → `linked` (`sale_id`, `sold_qty` por línea). Cuadra = venta no anulada, misma tienda cuando
    ambos lados la conocen, `saleCreatedAt` ±2 s y `saleTotal` iguales cuando el celular los mandó.
  - Hay venta pero no cuadra (p. ej. celular reinstalado: números reiniciados) → `mismatch`: guarda la venta hallada
    solo como dato, **no** suma a lo devuelto.
  - Vinculación manual (bandeja → «Vincular a venta…» / «Dejar sin venta»): solo mientras el informe esté por
    validar; queda en la auditoría (`seller_return_report.linked` / `.unlinked`, `linked_by`).
- **Tope por venta** (solo con `linked`): por producto, lo aceptado ≤ vendido − lo ya aceptado en otros informes
  vinculados a esa venta − lo devuelto en dinero que no nace de un informe (en unidades base). Excederlo da el error
  «supera lo vendido de esa venta (quedan N)» y no cambia nada. Un producto que no figura en la venta solo se acepta con
  «Aceptar sin venta» + nota; ese permiso **no** levanta el tope.
- **Venta declarada sin vincular** (`pending`/`mismatch`): aceptar o ajustar unidades exige confirmar «Aceptar sin venta»
  (`accept_without_sale` + nota); rechazar siempre se puede. Quedan marcadas en la auditoría
  (`accepted_without_sale`). Informes sin `saleLocalId` no piden nada (como antes).
- **Stock vs. dinero**: validar sube el stock. «Registrar devolución de dinero» (`return_money_for_seller_report`)
  crea la `sale_returns` con lo aceptado, fecha de **hoy en Bogotá**, `source_report_id` y
  `stock_from_report = true`: **no** vuelve a subir stock (si el informe nunca repuso stock, sí lo hace). Es
  idempotente por informe; anular esa devolución no baja stock y libera el informe para otra. El motivo `regret` se
  registra como «otro» con la nota.

### 4.1 `returnValidations` extendido (PC → celular, en `agenda.json`) — aditivo

Los campos de siempre no cambian (`reportId`, `status`, `acceptedQty`, `note`, `at`, `items`). Se añaden, **solo
cuando aplican** (un informe viejo se publica byte a byte igual que antes):

```json
{
  "reportId": "6f1c0c3e-9d1e-4c0b-8a2f-1b5a7c0d9e11", "status": "adjusted", "acceptedQty": 1,
  "note": "Una estaba abierta", "at": "2026-12-22T21:30:00Z",
  "items": [{ "productId": "7700000000043", "name": "Gomitas 80 g", "quantity": 2, "acceptedQty": 1 }],
  "saleLocalId": 118,
  "link": "linked",
  "moneyReturned": true
}
```

| Campo | Cuándo aparece | Significado |
|---|---|---|
| `saleLocalId` | `link = "linked"` | `sales[].local_id` de la venta a la que quedó atribuida (la de ese mismo celular). |
| `link` | `pending`, `linked` o `mismatch` (ausente = `none`, sin venta) | Estado del enlace. |
| `moneyReturned` | solo `true` | Ya existe la devolución de dinero. |
| `origin` | solo `"import"` | La decisión no la tomó el administrador: el PC **rechazó el informe al recibir la jornada** (H-10). |

`status` ∈ `accepted | adjusted | rejected`. Un `rejected` con `origin:"import"` trae `acceptedQty: 0` y en `note` el
motivo del rechazo (p. ej. «El motivo «foo» no es válido»); el informe **no** quedó guardado en el PC, así que el
vendedor debe levantarlo de nuevo. Un `rejected` sin `origin` es el administrador rechazando una devolución ya
guardada. Solo se publican informes de ese trabajador de los últimos 60 días, máximo 200, del más nuevo al más viejo.
Un celular viejo ignora los campos nuevos; las entradas `rejected` ya las entendía.

**Qué debe hacer el celular:** con `reportId` conocido, marcar el informe según `status`; si `origin == "import"`,
mostrarlo como «Rechazado por el PC: <note>» y permitir levantar uno nuevo; guardar `link`, `saleLocalId` y
`moneyReturned` para el historial de la venta. Cubre H-04 y la parte de informes de H-10; el rechazo de **ventas**
sueltas (`receipts`) no está en este paso.

## 5. Ediciones de ventas (P3)

Diseño: `DISENO-DEVOLUCIONES-EDICION-COBRO-2026-12-22.md` §3. Código: `src-tauri/src/modules/sales/sale_edits/`
(`parse`, `apply`, `import`, `diff`, `service`, `decisions`, `handlers`). Tabla `mobile_sale_edits` (076; P3 **no** añadió migración).

### 5.1 Camino 1 — la venta aún no se había enviado (bloque `edit` dentro de la venta)

La venta llega con su estado **actual** y se importa como cualquier venta (stock y totales con los valores de ahora;
nada de stock extra). El bloque solo deja rastro: fila `mobile_sale_edits` con `folded = true`, `status = 'applied'`,
`before_json` = `edit.previous`, `after_json` = la venta tal como llegó, `changes_json` = el diff, y
`imported_workday_sales.revision = edit.revision`. No genera `saleEditDecisions` (el celular no la espera).

Claves leídas de `edit`: `id` (obligatorio, ≤ 100), `revision` (≥ 1), `edited_at`, `reason`, `note`, `previous`. Todo lo demás se ignora.

### 5.2 Camino 2 — la venta ya viajó (`saleEdits[]` en la raíz de la jornada firmada)

```json
"saleEdits": [{
  "id": "e5b0c3a1-…", "localId": 118, "baseRevision": 0, "revision": 1,
  "editedAt": "2026-12-23T08:15:00-05:00", "reason": "error", "note": "Eran 4, no 6",
  "saleCreatedAt": "2026-12-22T09:41:07-05:00", "saleTotal": 18000000,
  "previous": { "total": 18000000, "discount": 0, "notes": null, "paid": 18000000, "credit": 0, "items": [] },
  "sale": { "observations": null, "subtotal": 12000000, "discount": 0, "tax": 0, "total": 12000000,
            "items": [{ "barcode": "7700000000043", "name": "Gomitas 80 g", "quantity": 4, "unit_price": 3000000,
                        "discount": 0, "tax": 0, "subtotal": 12000000 }],
            "payments": [{ "method": "cash", "amount": 12000000, "declared": false }] },
  "credit": null
}]
```

Validación del elemento (uno inválido **no** frena la jornada): `id` (texto ≤ 100), `localId` (entero ≥ 1), `revision`
(1–10 000), `editedAt` (RFC 3339), `reason` ∈ `error|discount|payment|other`, `note` ≤ 300 sin `<`/`>`, `sale` (objeto),
`credit` (`null` o `{id, amount, dueDate?, note?}`; `amount = 0` = sin fiado). `saleCreatedAt`/`saleTotal` ilegibles se ignoran.
Con `id` utilizable, el inválido queda `rejected` con su motivo (y el celular lo ve en `saleEditDecisions`); sin `id` solo
aparece en el reporte de importación (`sale_edits.errors`). Máximo **100** por jornada (las demás `rejected`).

**Idempotencia y orden.** Único por `(device_id, id)`: reenviar la misma edición (otra jornada, o la misma) no la repite.
Dentro de una jornada se procesan por `(localId, revision)`. `revision ≤ imported_workday_sales.revision` → `superseded`
(«Ya se aplicó la revisión N»); una mayor se aplica aunque falten intermedias (cada edición lleva la venta completa; el
«antes» se toma **de la base**, no de `previous`).

**Qué hace al aplicar** (misma validación y mismo cálculo que importar una venta: `prepare_sale`; IVA lo calcula el servidor;
pagos + fiado = total):

- Δ de stock **exacto, en unidades base, por producto**: `Δ>0` → salida de venta (`sale`, con `sale_id`); `Δ<0` → entrada
  `manual_in` («Edición de venta móvil <id>»). Una sola operación por producto, no «borrar y volver a descontar».
- Reemplaza `sale_items` **en el sitio** (las devoluciones apuntan a líneas), `sale_presentation_lines` y `sale_payments`
  (`declared:false` → `method_source='default'`); actualiza `subtotal, tax, discount, total, notes` conservando id, fecha,
  vendedor y factura. La comisión de un período **abierto** se recalcula sola (suma `sales.total`).
- Fiado: sin fiado → con fiado crea uno (id = `credit.id`); con fiado → lo actualiza (mismo registro); con fiado → sin fiado
  lo anula (`voided`, «Edición de venta») si no tiene abonos.
- Auditoría `edit_mobile_sale` en la misma transacción; `imported_workday_sales.revision/last_edit_at`; las ediciones
  anteriores que seguían «en revisión» pasan a `superseded`.

**Estados** (`mobile_sale_edits.status`):

| Estado | Cuándo | ¿Se toca la venta? |
|---|---|---|
| `applied` | Pasó todas las reglas y no necesita al administrador (o el administrador la aplicó). | Sí |
| `en_revision` | Necesita al administrador: **período del vendedor ya liquidado** (`payroll_settlements`), **stock que quedaría negativo** en un producto que no lo permite, o **quitar un fiado que ya tiene abonos**. | No |
| `orphan` | La venta (`localId`) aún no está en el PC. Se reintenta en cada importación del celular y al abrir la bandeja; a los **30 días** pasa a `rejected`. | No |
| `rejected` | Venta **anulada**; venta **rechazada al importarla** o **descartada** en el PC; `saleCreatedAt`/`saleTotal` no coinciden con la venta del PC (celular reinstalado); fiado nuevo menor que lo abonado; la edición deja un producto por debajo de lo ya **devuelto** (informes aceptados vinculados + devoluciones de dinero) o quita una línea con devolución; datos que no cuadran (subtotal, total, pagos…); el administrador la rechazó (con motivo). | No |
| `superseded` | Ya hay aplicada una revisión igual o mayor. | No |

**Período liquidado:** nunca se aplica sola ni en silencio: queda `en_revision` con el motivo y el administrador decide en
la bandeja. «Aplicar» ejecuta lo mismo y guarda `period_closed = true`; la liquidación cerrada **no se modifica**. La
diferencia de comisión se muestra como estimación (`base_delta` × % del vendedor) y, al aplicarla, queda registrada como
**ajuste por edición** pendiente del vendedor (P4b, migración 080): entra a la base de comisión del primer período que se
cierre después, una sola vez (ver `docs/NOMINA-AJUSTE-POR-EDICION.md`).

**Decisión del administrador** (`decide_sale_edit`): `apply` o `reject` (rechazar exige motivo). Solo sobre `en_revision`/`orphan`
(`orphan` solo se puede rechazar hasta que llegue su venta). Aplicar no la frenan el período liquidado ni el stock negativo
(la venta ya ocurrió), pero **sí** un fiado con abonos que se quisiera quitar. Auditoría `edit_mobile_sale` /
`reject_mobile_sale_edit` con quién decidió; automáticas: `hold_mobile_sale_edit`, `reject_mobile_sale_edit`.

### 5.3 PC → celular: `saleEditDecisions[]` en `agenda.json` (aditivo)

Una entrada por edición del trabajador (camino 2) de los últimos **60 días**, máximo **200**, de la más reciente a la más vieja.
Sin ediciones el campo no se escribe (el archivo queda byte a byte igual que antes).

```json
"saleEditDecisions": [{
  "editId": "e5b0c3a1-…", "saleLocalId": 118, "revision": 1,
  "status": "en_revision",
  "note": "El período del vendedor ya está liquidado: el administrador decide si aplicarla",
  "at": "2026-12-23T12:00:00Z"
}]
```

| `status` | Qué debe hacer el celular |
|---|---|
| `applied` | El PC ya descontó el Δ: dejar de restarlo localmente. Marcar «Aplicada». |
| `en_revision` | Pendiente: **seguir restando** el Δ y mostrar «En revisión del administrador» + `note`. Llegará `applied` o `rejected`. |
| `orphan` | Pendiente: el PC aún no tiene esa venta. Seguir restando; mostrar `note`. |
| `rejected` | No se aplicó (`note` = motivo). Dejar la venta con «Edición rechazada por el administrador», avisar y pedir corregir con una nueva edición. El PC **no** deshace nada en el celular. |
| `superseded` | Una revisión igual o mayor ya está aplicada: no hacer nada con esta. |

`at` = cuándo se decidió (o se recibió, mientras sigue pendiente). Una edición enviada **sin** entrada en `saleEditDecisions`
es «pendiente sin respuesta» (no `applied`). La ventana de 60 días/200 es la misma de `returnValidations`.

**Qué debe emitir el celular** (nada nuevo respecto a su contrato): `saleEdits[]` solo cuando `capabilities.saleEdits == 1`; `id`
estable por edición; `saleCreatedAt`/`saleTotal` = la venta **como llegó al PC** (la original, no la de la última revisión);
`localId` = `sales[].local_id`; reenviar mientras la jornada no se confirme (es idempotente); `revision` creciente por venta.

## 6. Migraciones

Solo aditivas y re-ejecutables (`IF NOT EXISTS`); se probaron sobre una base de la 074 con datos.

- **076** `ventas_moviles_identidad_edicion_cobro`: `imported_workday_sales.source_local_id/revision/last_edit_at`
  (relleno por el sufijo numérico del `source_sale_id`), `sale_payments.method_source` (`explicit|default`,
  por defecto `explicit`), tabla `mobile_sale_edits`.
- **077** `devoluciones_atribuidas`: `seller_return_reports.kind/sale_id/sale_local_id/sale_invoice/sale_created_at/
  sale_total/sale_link/linked_by/linked_at`, `seller_return_report_items.sold_qty`, `sale_returns.source_report_id/
  stock_from_report`, y el CHECK de motivo ampliado con `regret`.
- **P3** no añadió migraciones (la 078 estaba reservada y no hizo falta: `mobile_sale_edits` de la 076 alcanzó).
- La **075** está reservada para otra rama (compra por cajas): no es requisito de estas.

## 7. Pruebas

- Rust: `sale_edit_integration` (cantidad ↑/↓ con stock exacto, pagado↔fiado, abonos, devolución atribuida, período liquidado → en revisión → aplicar/rechazar, idempotencia y orden de revisiones, venta inexistente/rechazada/anulada, `edit` plegado, jornada vieja idéntica, stock negativo, `saleEditDecisions` en la agenda), `workday_import_integration` (jornada vieja, campos nuevos, ilegibles, pago sin método, mixta/toda fiada/mal
  repartida, reimportar, `regret`), `fiados_integration`, `agenda_integration` (capacidades en toda agenda),
  `migration_upgrade` (076/077 sobre base 074 con datos y re-ejecución), pruebas unitarias de `seller_reports::validate`
  y de `agenda::capabilities`.
- Frontend: `src/utils/workday.test.ts` (pagado + fiado = total, pago sin método, créditos mal formados).

## 8. Qué necesitan los siguientes pasos

- **P1** (informes «sin método»): agrupar por `(method, method_source)` en `reports/repository.rs`; ya hay datos con
  `method_source='default'`.
- **P2** (devoluciones atribuidas): **hecho** (§4.0, §4.1). Pruebas: `return_attribution_integration`.
- **P3** (ediciones): **hecho** (§5). Pruebas: `sale_edit_integration`. **P4** (etiquetas «Editada»/«Devolución»/«Arrepentimiento», filtro y tarjetas «Cambios» y «Devoluciones y arrepentimientos» en el historial) y **P4b** (ajuste de nómina por ediciones de períodos cerrados): hechos.

## 9. Tolerancia con celulares anteriores (`pc-hardening`, D-01 … D-06)

Un APK anterior sigue en la calle. Regla general: **un texto libre o una fecha mala nunca tumba una venta**. Todo lo
que sigue es solo del lado PC; el formato de la jornada no cambia. Pruebas: `tests/cross_contract_phone.rs` con los
archivos de `tests/data/cross/apk-anterior/`.

| Id | Regla | Dónde |
|---|---|---|
| D-01 | **Texto libre = sanear, nunca rechazar.** `<` → `‹`, `>` → `›`, se quitan los caracteres de control (salvo salto de línea y tabulador), se recorta y, si pasa el tope, se corta. Aplica a: nota y `storeName` de fiados y abonos, `note` y `credit.note` de ediciones, `note`/`storeName`/nombre de producto/`saleInvoice` de informes y `observations` de la venta. Los **identificadores** (ids, `storeId`, fechas, motivos) **no** son texto libre y siguen validándose. Antes, una nota con `<` rechazaba el fiado y, por arrastre, la venta entera («Los pagos no suman el total de la venta»). | `modules/free_text.rs`; `fiados/import.rs`; `sale_edits/parse.rs`; `seller_reports/validate.rs`; `workday_import` |
| D-03 | **`dueDate` anterior a la fecha de la venta (o ilegible) no rechaza nada:** el fiado se guarda **sin vencimiento** y la jornada deja constancia en su registro de recepción: `credit.warnings = [["credit", "<id>", "vencimiento inválido ignorado: …"]]` (campo aditivo, solo aparece si hay avisos; el PC los muestra junto a los avisos de precios al importar). En una edición el mismo vencimiento se ignora. | `fiados/import.rs` (`CreditOutcome.warnings`) |
| D-02 | **Cantidad sobre el máximo (10 000) en un informe:** se rechaza solo **esa línea**, con motivo, y el informe se guarda con las demás. La línea descartada queda en «informes rechazados» con la clave `#línea:<uuid>:<n>` (no se publica al celular como informe rechazado). Si el informe se queda **sin ninguna línea válida**, se rechaza completo con el motivo de la línea. Cantidad 0, negativa o no entera sigue rechazando el informe. | `seller_reports/validate.rs`, `import.rs` |
| D-06 | **Informe sobre una venta editada en el celular:** el total declarado cuadra si coincide con el total actual de la venta **o** con el de cualquier edición de ese celular para esa venta en estado `applied`, `en_revision` u `orphan` (no `rejected` ni `superseded`). Los informes `mismatch` (no vinculados a mano y aún por validar) se reevalúan en cada importación, también tras importar `saleEdits`, así que si la edición llega después que el informe, este se vincula solo. | `seller_reports/link.rs` |
| — | El texto de rechazo de una edición que viaja al celular (`saleEditDecisions[].note`) es «Rechazada por el administrador: …»: **no lleva el nombre** de quien decidió (sí queda en la auditoría del PC). | `sale_edits/service.rs` |
