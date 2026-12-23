# Contrato PC ↔ celular: fiados y validación de devoluciones

Todo es **aditivo**: ningún campo existente cambia. Un celular o un PC anterior
sigue funcionando (el PC ignora lo que no conoce y el celular no mira lo que no
entiende). Importes en **centésimas** (enteros), sin IVA.

Estado: el PC está implementado (rama `feat/pc-fiados`, migraciones 072 y 073).
**El lado del celular está PENDIENTE** (ver el final).

## 1. Celular → PC: fiados dentro de la jornada firmada

Dos campos opcionales en la raíz de la jornada (`WorkdayExport v1`, `schema_version` sigue en 1).
La firma cubre todo el `payload`, así que también cubre estos campos.

### `creditSales`: lista de fiados

```json
"creditSales": [{
  "id": "c0a8…",              // obligatorio, único por celular (UUID recomendado), ≤100
  "saleId": "sale-1",         // opcional: id de la venta de la jornada de la que nace
  "storeId": "TDA:12",        // opcional: customer_key de la tienda (TDA:<id> o local:<id>)
  "storeName": "La Esquina",  // obligatorio, ≤150
  "date": "2026-12-20",       // obligatorio, AAAA-MM-DD
  "dueDate": "2026-12-27",    // opcional, ≥ date
  "amount": 8000000,          // obligatorio: lo que quedó debiendo (parte NO pagada de la venta)
  "note": "Pagan el viernes"  // opcional, ≤500
}]
```

- `amount` es solo la parte fiada. La venta se envía en `sales` con `saleId` igual a su `id` y **solo con los pagos
  realmente cobrados**: pagado + fiado debe ser igual al total. Ejemplo: compra de 150 000 → `payments` 100 000 y
  `creditSales[].amount` 50 000 (fiado) y llega a Fiados del PC. Una venta toda fiada va con `payments: []`.
  Si falta el `creditSales` con ese `saleId`, la venta sigue exigiendo pagos que sumen el total (como hoy).
  El PC **no** crea la venta desde el fiado.
- Idempotencia: `(device_id, id)`. Reenviar el mismo fiado (misma o distinta jornada) no duplica.
- Cliente: el PC vincula por `storeId` (`workday_customers` o `TDA:<id>`); si no puede, el fiado
  queda con `storeName` y sin cliente (se ve igual en Fiados).

### `creditPayments`: abonos (a un fiado de esta u otra jornada)

```json
"creditPayments": [{
  "id": "p-77…",                 // obligatorio, único por celular
  "creditId": "c0a8…",           // obligatorio: id de un creditSales ya enviado (antes o ahora)
  "amount": 3000000,             // >0 y ≤ saldo del fiado
  "method": "cash",              // cash | transfer | card (por omisión cash)
  "paidAt": "2026-12-21T10:00:00-05:00",   // RFC 3339
  "note": "Abono en tienda"      // opcional, ≤300
}]
```

- Idempotencia: `(device_id, id)`. Un abono que supera el saldo, o de un fiado desconocido o anulado, se rechaza.
- Los rechazos **no frenan la jornada**: quedan en la lista «rechazados al importar» de Fiados y en la
  respuesta de importación (`credit.rejected`). Máximo 500 fiados y 500 abonos por jornada.

## 2. PC → celular: decisiones sobre devoluciones (`returnValidations`)

El vendedor **declara** la devolución (`returnReports`, sin cambios). El stock solo vuelve al
inventario del PC cuando el administrador la **valida** en «Devoluciones por validar»
(aceptar / ajustar cantidades / rechazar, con nota; cada decisión queda en la auditoría).

El PC publica las decisiones en el `agenda.json` del trabajador (`configuracion/<id>/agenda.json`,
mismo medio que ya usa), en un campo nuevo; si no hay decisiones recientes el campo no aparece:

```json
"returnValidations": [{
  "reportId": "6f1c0c3e-…",         // = returnReports[].id
  "status": "accepted",             // accepted | rejected | adjusted
  "acceptedQty": 3,                 // unidades aceptadas en total (rechazada = 0)
  "note": "Dos llegaron en mal estado",   // opcional
  "at": "2026-12-22T21:30:00Z",     // cuándo decidió el administrador
  "items": [                        // solo con adjusted: aceptadas por línea
    { "productId": "7700000000043", "name": "Gomitas 80 g", "quantity": 4, "acceptedQty": 2 }
  ]
}]
```

- Se publican las decisiones de los últimos 60 días (máx. 200), las más recientes primero.
- El celular las cruza por `reportId` y marca su informe como aceptado / rechazado / ajustado.
  Es idempotente: la misma decisión puede llegar muchas veces.
- Las decisiones salen en la siguiente publicación (unos segundos después de validar; si no hay Drive/relé, al volver a haber).

## 3. Pendiente en el celular (no hecho aquí)

0. Pantalla de cobro con solo dos conceptos: **Pagado** y **Fiado** (pueden convivir en una misma venta).
   Quitar los métodos de pago (efectivo/tarjeta/transferencia) y el cálculo de billete/cambio («recibido / devuelve»).
   El «pagado» se envía como pago `cash` en `payments` (el PC aún exige un método) y el «fiado» como `creditSales`.
1. Añadir `creditSales` y `creditPayments` a la jornada exportada y firmada: pantalla «Vender fiado»
   (cliente obligatorio, vencimiento opcional) y «Registrar abono»; ids UUID propios.
   Quitar «Vender sin cliente» (el fiado exige tienda).
2. Leer `returnValidations` del `agenda.json` y mostrar el estado de cada devolución declarada
   (por validar / aceptada / ajustada / rechazada, con la nota del administrador).
3. Una devolución declarada **no** debe subir el stock en el celular hasta que llegue su `accepted`/`adjusted`.
