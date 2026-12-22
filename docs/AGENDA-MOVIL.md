# Agenda del trabajador en el celular

Lado celular de la «Agenda semanal por trabajador» (backlog por día). El PC publica; el celular descarga, muestra y, si el rol es entregador, devuelve resultados de entrega con la jornada.

## 1. `agenda.json` (PC → celular)

Se busca junto a la configuración del trabajador (`configuracion/<id>/agenda.json`, y en las mismas carpetas que usa `Configuracion_*.json`), con la misma sincronización que el inventario. Un PC viejo no lo publica: el celular funciona igual (estado vacío «Tu oficina aún no te asignó agenda»).

```json
{
  "version": 1,
  "workerId": "w-1",
  "role": "seller | deliverer",
  "updatedAt": "2026-12-21T10:00:00-05:00",
  "weeks": {
    "1": [ { "id": "uuid", "kind": "visit | task | delivery", "storeId": "…", "storeName": "…",
             "text": "…", "saleId": "…", "saleRef": "…", "amountDue": 1250000, "position": 1 } ],
    "2": [], "3": [], "4": [], "5": [], "6": [], "7": []
  }
}
```

`1` = lunes … `7` = domingo; `amountDue` en centavos (unidad menor, igual que el resto de montos).

### Validación (el archivo es un dato no confiable)
- Máximo 512 KB, 200 entradas por día, 1000 en total; versión 1; `role` ∈ {`seller`,`deliverer`}; `updatedAt` ISO válido.
- Textos con tope (id 64, tienda 120, texto 500, referencia 60) y sin caracteres de control; **se muestran siempre como texto plano**, nunca se interpretan.
- Cada tipo exige lo mínimo: `visit` → `storeId` o `storeName`; `task` → `text`; `delivery` → `saleId`. `amountDue` entero ≥ 0; `position` entero ≥ 0.
- Una entrada inválida o con `id` repetido el mismo día se omite (el resto de la agenda sirve); un archivo inválido se ignora y se conserva la última agenda buena, con un aviso en la pantalla (no cuenta como falla de sincronización).
- Una agenda con `updatedAt` más viejo que la guardada no la reemplaza (Drive puede mostrar versiones atrasadas). Una de otro trabajador no se aplica.

## 2. Almacenamiento (migración 5, aditiva)
Tablas nuevas: `agenda` (última agenda válida y `first_day`), `agenda_task_done` (pendientes de texto hechos, solo local) y `delivery_results`. No toca datos existentes.

## 3. Pantalla (Informes › Agenda)
- Día actual = día de la semana en huso Bogotá (1 = lunes); orden por `position`.
- **Hoy**, **Atrasado** (visitas y entregas de días anteriores de esta semana sin cumplir, solo desde que llegó la primera agenda; las tareas no se reclaman) y **Mañana** (vista previa; el domingo mira al lunes). Selector de los 7 días.
- Una visita está «Hecha» el día D si ese día hay una venta completada o un informe de visita para esa tienda (misma información que «Mi semana»). Un cliente que sale en varios días aparece en cada uno.
- Tocar una visita abre `/sales?store=<id>`: el flujo de venta de siempre con la tienda elegida (solo si la tienda está en tu ruta y el día no es futuro).
- Rol `deliverer`: pestañas Agenda y Devoluciones; no hay botón de venta; cada entrega trae «Entregado» (monto cobrado opcional) y «No entregado» (motivo; «Otro» exige nota).

## 4. Resultados de entrega (celular → PC)
Campo opcional y aditivo de la jornada v1, dentro del texto firmado (Ed25519), igual que `returnReports`:

```json
"deliveryResults": [
  { "id": "uuid", "saleId": "…", "status": "delivered | not_delivered",
    "reason": "closed | absent | rejected | no_stock | other", "note": "…",
    "at": "ISO8601", "collected": 1250000 }
]
```

- `reason` solo con `not_delivered`; `collected` (centavos) solo con `delivered` y > 0; `note` ≤ 300.
- Sin resultados, la clave **no existe** (la jornada es idéntica a la anterior). Un resultado va en la jornada del día (Bogotá) de `at`; una jornada puede llevar solo resultados.
- Idempotente por `id`: se edita mientras `sent_export_id` es NULL; al cerrarse en una jornada queda fijo y el reenvío lleva los mismos `id`.
- No crea ventas ni mueve inventario.

## 5. Decisiones y límites
- «Hecho» de una entrega: entregada vale para cualquier día; «no entregada» solo cierra el día en que se anotó.
- El respaldo del celular no incluye las tablas nuevas (igual que `return_reports`): la agenda se vuelve a descargar y los resultados sin enviar viven en la base.

## 6. Alineación con el PC (`docs/AGENDA-TRABAJADORES.md` de `feat/pc-agenda`, leído sin commitear)
- Ruta y esquema coinciden: `configuracion/<id>/agenda.json`, 7 claves, campos opcionales ausentes (sin `null`).
- Diferencias compatibles: el celular limita la nota de entrega a 300 caracteres (el PC acepta 500); un entregador vinculado puede traer también visitas y pendientes de su plantilla: se muestran, pero sin botón de venta.
- El PC retira de la agenda las entregas ya entregadas en la publicación siguiente; el celular las marca «Entregado» mientras tanto.
