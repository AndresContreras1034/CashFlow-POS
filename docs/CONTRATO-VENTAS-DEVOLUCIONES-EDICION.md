# Contrato PC ↔ celular: identidad de venta, cobro simplificado, devoluciones atribuidas y capacidades

Todo es **aditivo**: ningún campo existente cambia ni se vuelve obligatorio. `schema_version` sigue en 1 y la firma
de la jornada cubre todo el `payload`. Importes en **centésimas** (enteros), sin IVA (el servidor calcula el IVA
incluido; el `tax` del archivo es informativo). Complementa a `CONTRATO-DEVOLUCIONES-FIADO.md` (no lo edita).

Estado de implementación en el PC (rama `feat/pc-p0`, migraciones **076** y **077**):

| Parte | Estado en el PC | Capacidad |
|---|---|---|
| Fiados / venta mixta (`creditSales`) | **Implementado** (072 + importador) | `fiados` = **1** |
| `local_id`, `payments[].declared`, pago sin método (§1, §2) | **Guardado** (P0) | — (el PC viejo los ignora sin error) |
| Informes `regret` y atribución a venta (§4) | **Guardado** (P0): se acepta y se almacena; el enlace con la venta, el tope por venta y la bandeja son P2 | `regret` = 0, `returnAttribution` = 0 |
| Ediciones de ventas (`saleEdits`, §5) | **Solo diseño** (P3); la tabla `mobile_sale_edits` ya existe, vacía | `saleEdits` = 0 |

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
  "capabilities": { "fiados": 1, "saleEdits": 0, "returnAttribution": 0, "regret": 0 }
}
```

- Cada valor es el entero `1` (encendido) o `0` (apagado). Campo ausente = PC viejo = todo apagado. El celular ignora
  claves que no conoce (se pueden añadir capacidades sin romper celulares viejos). Formato completo y comportamiento
  del celular: `docs/CONTRATO-CAPACIDADES.md` del celular.
- Fuente única en el PC: `src-tauri/src/modules/agenda/capabilities.rs`. **Una constante por capacidad**
  (`CAP_FIADOS`, `CAP_SALE_EDITS`, `CAP_RETURN_ATTRIBUTION`, `CAP_REGRET`) y una función `current()`. Quien termine
  P2 pone `CAP_RETURN_ATTRIBUTION` y `CAP_REGRET` en 1; quien termine P3, `CAP_SALE_EDITS`. **Solo se pone en 1 cuando el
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
| móvil→PC | `sales[]` | `edit{…}` | ignorado (P3) |
| móvil→PC | raíz | `saleEdits[]` | ignorado (P3) |
| PC→móvil | `agenda.json` | `capabilities` | **publicado** (§0) |
| PC→móvil | `agenda.json.returnValidations[]` | `saleLocalId`, `link`, `moneyReturned` | pendiente (P2) |
| PC→móvil | `agenda.json` | `saleEditDecisions[]` | pendiente (P3) |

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
  y `sale_link` = `pending` si trae `saleLocalId`, `none` si no. `sale_id` y `linked_*` quedan vacíos hasta P2, que
  resuelve `pending` → `linked | mismatch`, aplica el tope por venta y devuelve `returnValidations` extendido.
- Un informe viejo (sin esos campos) se guarda como antes: `kind='return'`, `sale_link='none'`.
- **Mientras `returnAttribution`/`regret` valgan 0** el celular no debe emitir estos campos: un PC con P0 los guarda,
  pero sin enlace ni validación por venta.

## 5. Ediciones de ventas (referencia; NO implementado en P0)

El diseño completo está en `DISENO-DEVOLUCIONES-EDICION-COBRO-2026-12-22.md` §3. P0 solo crea la tabla
`mobile_sale_edits` (migración 076) y la columna `imported_workday_sales.revision`. `saleEdits[]` y `sales[].edit` se
ignoran hasta P3, que pondrá `capabilities.saleEdits = 1`.

## 6. Migraciones

Solo aditivas y re-ejecutables (`IF NOT EXISTS`); se probaron sobre una base de la 074 con datos.

- **076** `ventas_moviles_identidad_edicion_cobro`: `imported_workday_sales.source_local_id/revision/last_edit_at`
  (relleno por el sufijo numérico del `source_sale_id`), `sale_payments.method_source` (`explicit|default`,
  por defecto `explicit`), tabla `mobile_sale_edits`.
- **077** `devoluciones_atribuidas`: `seller_return_reports.kind/sale_id/sale_local_id/sale_invoice/sale_created_at/
  sale_total/sale_link/linked_by/linked_at`, `seller_return_report_items.sold_qty`, `sale_returns.source_report_id/
  stock_from_report`, y el CHECK de motivo ampliado con `regret`.
- La **075** está reservada para otra rama (compra por cajas): no es requisito de estas.

## 7. Pruebas

- Rust: `workday_import_integration` (jornada vieja, campos nuevos, ilegibles, pago sin método, mixta/toda fiada/mal
  repartida, reimportar, `regret`), `fiados_integration`, `agenda_integration` (capacidades en toda agenda),
  `migration_upgrade` (076/077 sobre base 074 con datos y re-ejecución), pruebas unitarias de `seller_reports::validate`
  y de `agenda::capabilities`.
- Frontend: `src/utils/workday.test.ts` (pagado + fiado = total, pago sin método, créditos mal formados).

## 8. Qué necesitan los siguientes pasos

- **P1** (informes «sin método»): agrupar por `(method, method_source)` en `reports/repository.rs`; ya hay datos con
  `method_source='default'`.
- **P2** (devoluciones atribuidas): `prepare_sale`/`insert_prepared_sale` no cambian; usar `source_local_id` para resolver
  `sale_link`; `ReportSource`/`store_reports` ya guardan los campos; poner `CAP_RETURN_ATTRIBUTION` y `CAP_REGRET` en 1
  al terminar.
- **P3** (ediciones): reutilizar `prepare_sale` (valida y calcula sin insertar) y `insert_prepared_sale`; la tabla
  `mobile_sale_edits` existe; poner `CAP_SALE_EDITS` en 1 al terminar.
