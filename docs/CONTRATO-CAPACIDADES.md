# Contrato de capacidades (PC → celular)

Para que un celular nuevo nunca pierda datos contra un PC viejo, el celular **solo emite** lo que el PC
declara entender. El PC lo declara en el campo aditivo `capabilities` de `agenda.json` (el mismo archivo que
ya publica por trabajador; ver `AGENDA-TRABAJADORES.md`).

## Formato

```json
{
  "version": 1,
  "workerId": "V003",
  "role": "seller",
  "updatedAt": "2026-12-23T08:00:00-05:00",
  "weeks": { "1": [] },
  "capabilities": { "fiados": 1, "saleEdits": 1, "returnAttribution": 1, "regret": 1 }
}
```

- Cada valor es el entero **`1`** (encendido) o `0`. Solo `1` (o `true`) enciende; cualquier otra cosa
  (`0`, `"1"`, `null`, texto, objetos…) cuenta como apagado.
- **Campo ausente = PC viejo = todo apagado.** `capabilities` roto (no es un objeto) = todo apagado.
  Claves desconocidas se ignoran (se pueden añadir capacidades nuevas sin romper celulares viejos).
- El PC debe publicar `capabilities` en la agenda de **todos** los trabajadores (también los sin tareas):
  si el celular no recibe agenda, no sabe nada del PC y deja todo apagado.
- El celular sigue a la agenda más reciente (`updatedAt`): una agenda más vieja no vuelve a encender lo que
  una más nueva apagó. Si un PC se desactualiza, basta publicar la agenda con el valor en `0`.

## Qué significa cada capacidad (qué debe cumplir el PC antes de poner `1`)

| Clave | El PC garantiza | Si está apagada, el celular… |
|---|---|---|
| `fiados` | Importa `creditSales[]` (fiado y pago mixto) sin invalidar el archivo cuando `pagos < total`, ni el frontend de recepción (`workday.ts`) ni Rust (`mod.rs` pagos=total). Idempotente por `(device_id, creditSales.id)`. | No ofrece «Fiado»/mixto en el cobro (solo «Pagado») y avisa «El PC aún no admite fiado: actualiza el PC». No registra fiado nuevo ni aumenta el fiado al editar. **No emite** ventas que ya lleven fiado: quedan pendientes en el celular (y su stock sigue descontado) hasta que se encienda. |
| `saleEdits` | Importa `saleEdits[]` (ediciones de ventas ya enviadas) y devuelve `saleEditDecisions[]` en la agenda con `applied`/`rejected`/`en_revision`… para cada edición. | Bloquea «Editar venta» en ventas **ya enviadas** (las no enviadas se editan en el sitio: viajan como venta normal; su bloque `edit` lo ignora un PC viejo sin error). No emite `saleEdits` pendientes. |
| `returnAttribution` | Lee `saleLocalId`, `saleInvoice`, `saleCreatedAt`, `saleTotal` de `returnReports[]`. | Guarda la atribución a la venta solo en el celular; no envía esos campos. |
| `regret` | Acepta informes con `reason:"regret"` (y `kind:"regret"`): CHECK/`REASONS` de `seller_reports`. | El formulario no ofrece «Arrepentimiento» y avisa; un informe `regret` ya guardado no se emite (queda pendiente, sin perderse). |

## Respuestas del PC que el celular muestra

- `returnValidations[]` con `status:"rejected"` y `note`: el informe se muestra «Rechazado por la oficina» con el
  motivo (ya no «Enviado»). El PC debe emitir una validación `rejected` por cada informe que rechace
  (hoy los rechazos solo quedan en `seller_return_report_rejections`, sin llegar al celular: H-10).
- `saleEditDecisions[]`: una edición enviada **sin decisión** se trata como *pendiente* («Edición sin respuesta
  del PC»): su Δ de inventario sigue restando en el celular hasta que llegue `applied`. Solo `applied`
  explícito deja de restar el Δ (porque el PC ya lo descontó).

### `returnValidations` extendido (M5)

Campos aditivos que el celular lee (los guarda en `return_reports`, esquema V10; un PC que no los manda sigue igual):

| Campo | Qué hace el celular |
|---|---|
| `origin: "import"` (solo con `status:"rejected"`) | El PC rechazó el informe **al recibir la jornada y no lo guardó**. Se muestra «Rechazado por el PC» con el motivo (`note`) y el botón «Levantar uno nuevo con estos datos» (otro `id`). |
| `moneyReturned: true` | «La oficina ya devolvió el dinero de este informe». |
| `saleLocalId` | Venta (de este celular) a la que el PC atribuyó el informe; se muestra si es otra que la declarada. |

## Lo que el celular ajusta para que el PC no rechace nada (M5)

- Textos libres que salen hacia el PC (observaciones, notas de fiado/abono/edición/entrega/informe, nombres de producto y
  tienda del informe): `<` → `‹`, `>` → `›`, controles → espacio (`utils/exportText.ts`). El PC rechaza el elemento entero
  con `<`/`>` y, en un fiado, la venta quedaría sin su deuda.
- Cantidad máxima por producto en un informe de devolución: **10 000** (la del PC), antes 100 000.
- Vencimiento del fiado: `AAAA-MM-DD` real y no anterior al día de la venta (si no, el PC rechaza el fiado).

## `visit_id` estable (H-06)

`visits[].id` ahora es `visit-<hash16>` con `hash16 = hash(worker, día, tienda, arrived_at)` (sin el sello de
cierre de la jornada): la misma llegada reenviada en otra jornada del mismo día conserva el id y el
`PRIMARY KEY (device_id, visit_id)` + `ON CONFLICT DO NOTHING` la deduplica. Las visitas ya enviadas conservan
el id con que viajaron (una sola vez, en la transición, puede verse una visita duplicada con id viejo + id nuevo).
Si la visita no tiene llegada marcada, `arrived_at` sale de la hora del primer registro pendiente y puede no ser
estable entre jornadas.

## Pruebas sugeridas para el PC

1. Agenda sin `capabilities` → celular sin fiado/ediciones enviadas/regret.
2. Agenda con `{"fiados":1}` → el celular ofrece «Fiado»; jornada con `creditSales` se importa completa.
3. Quitar `fiados` de la agenda → el celular vuelve a «solo Pagado» y retiene las ventas con fiado pendientes.
