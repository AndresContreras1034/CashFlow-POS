# Agenda semanal por trabajador

Contrato entre el PC (escritorio) y el celular. Migración 068 (aditiva). Sin IVA, sin sueldos ni costos.

## Qué es

- **Vendedor**: plantilla semanal editable en el PC (Entregas → Agenda). Cada día (1 = lunes … 7 = domingo) tiene
  *visitas* (a tiendas asignadas al trabajador; la misma tienda puede estar en varios días, una vez por día) y
  *pendientes* de texto libre. El orden del día es el de la lista.
- **Entregador**: sus entregas NO se escriben; se derivan de las rutas por día (061): ventas completadas con
  `delivery_date` y `delivery_route_id` en una ruta cuyo `driver_id` es suyo. Para usar el celular, el entregador se
  vincula a un trabajador (tabla `agenda_driver_links`, desde la propia pantalla) y su agenda se publica en la carpeta
  de ese trabajador con `role: "deliverer"`. Un trabajador vinculado también conserva su plantilla de visitas/pendientes.
- Las entregas cubren **hoy y los 6 días siguientes** (cada día de la semana aparece una vez, el próximo que le toque
  desde hoy). Las ya entregadas (último resultado `delivered`) salen del archivo. Una venta sin ruta no tiene entregador y no se publica.

## Publicación (PC → celular)

`configuracion/<workerFolder>/agenda.json`, la misma carpeta que `Configuracion_*.json` (`<workerFolder>` = id del
trabajador saneado igual que el resto: `vendor_folder` + `sanitize_vendor_id`; el celular ya lo calcula con `safeId`).

- Un archivo por trabajador activo, con nombre fijo (se sobrescribe); semanas vacías se publican igualmente (así borrar algo se propaga).
- Idempotente: solo se reescribe si cambió el contenido (la huella ignora `updatedAt`). Se publica al guardar la agenda,
  al cambiar rutas/entregas, en la hora diaria y en cada publicación pendiente.
- Protección: igual que el resto de la configuración. Solo el PC (clave de administrador) escribe en `configuracion/`; el
  celular únicamente lee (su clave no puede escribir allí). No se firma (igual que `Configuracion_*.json`). **Límite
  conocido**: la clave del celular es una sola para todos, así que el aislamiento «solo mi agenda» es por convención
  (el celular lee únicamente `configuracion/<su id>/`); el archivo no lleva sueldos, costos, teléfonos ni datos de otros trabajadores.
- Compatibilidad: un celular anterior elige solo `Configuracion_*` en esa carpeta y no lo ve; un PC anterior no lo
  genera ni lo lee; la limpieza de Drive no toca `agenda.json`.

### Esquema (exacto)

```
{
  version: 1,
  workerId: string,                       // id del trabajador (mismo que Configuracion_*.json y la jornada)
  role: 'seller' | 'deliverer',           // 'deliverer' si el trabajador está vinculado a un entregador
  updatedAt: ISO8601,                     // UTC, p. ej. "2026-12-22T14:05:09Z"
  weeks: {                                // siempre las 7 claves "1".."7" (lunes..domingo)
    '1'..'7': [
      {
        id: uuid,                         // visit/task: estable (guardado); delivery: determinista por (trabajador, venta, día)
        kind: 'visit' | 'task' | 'delivery',
        storeId?: string,                 // customers.id como texto (= customer_id de route_stores)
        storeName?: string,
        text?: string,                    // solo task
        saleId?: string,                  // solo delivery: sales.id como texto
        saleRef?: string,                 // solo delivery: factura de origen del celular o "#<id>"
        amountDue?: integer,              // solo delivery, centavos por cobrar (total − pagos); se omite si no hay nada por cobrar
        position: integer                 // 1..n dentro del día, ya ordenado (entregas primero, luego la plantilla)
      }
    ]
  }
}
```

Campos opcionales ausentes no se escriben (no hay `null`). `visit` lleva `storeId`+`storeName`; `task` solo `text`;
`delivery` lleva `saleId`, `saleRef` y, si hay cliente, `storeId`+`storeName`. Una visita solo se publica si la tienda
sigue activa y asignada a ese trabajador.

## Resultados de entrega (celular → PC)

Campo opcional en la jornada exportada (dentro del mismo JSON firmado, junto a `sales`, `visits`…):

```
deliveryResults: [
  {
    id: uuid,
    saleId: string,                       // el `saleId` publicado
    status: 'delivered' | 'not_delivered',
    reason?: 'closed' | 'absent' | 'rejected' | 'no_stock' | 'other',
    note?: string,                        // ≤ 500 caracteres
    at: ISO8601,                          // con zona horaria
    collected?: integer                   // centavos
  }
]
```

Reglas del importador (`modules/agenda/results.rs`, una sola línea de enganche en `workday_import`):

- Sin el campo, la jornada se importa exactamente igual que antes.
- Idempotente por `id` (el mismo resultado en otra jornada no se duplica). Máximo 500 por jornada.
- Un resultado inválido (id no UUID, `saleId` inexistente/anulada, `status`/`reason` fuera de lista, `at` ilegible o
  de más de 1 día en el futuro, `collected` negativo o no entero, nota > 500) se descarta **sin frenar la jornada**;
  un campo que no es lista se ignora. Los datos viajan dentro de lo firmado: alterarlos invalida la jornada completa.
- `reason` solo se guarda con `not_delivered`; `collected` solo con `delivered` (si llegan de más se descartan, no se rechaza).
- NO cambia importes de ventas ni stock: solo se registra (`delivery_results`). El último resultado por venta (por `at`)
  se ve en Entregas → Entregas de la semana: entregada / no entregada (motivo) / pendiente, quién y cuándo.
- Un resultado `delivered` saca esa entrega de la agenda publicada en la siguiente publicación.

## Decisiones donde había ambigüedad (lo más simple y compatible)

- Entregador sin celular: se ve en el PC pero no se publica; con celular se vincula a un trabajador (su identidad en el celular).
- `saleRef`: `source_invoice` si la venta vino de un celular; si no, `#<id>`.
- `amountDue` = total de la venta − pagos registrados, nunca negativo.
- Sin tabla de rechazos de resultados: se cuentan y se registran en el log, no se muestran en pantalla.
