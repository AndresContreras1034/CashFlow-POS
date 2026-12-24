# ADM-11 fase 2: «el inventario incluye hasta la venta N de M» (base de QOE-11 / QOE-15)

Fecha: 2026-12-24 · PC. Complementa `DISENO-QOE11-QOE15-MI-CARGA-STOCK-COMPARTIDO-2026-12-23.md` (§3.2).

## Problema
El inventario que recibe cada celular dice qué **jornadas** ya incluye (`applied_shift_ids`, `applied_before`,
`partial_shift_ids`, `unapplied_sale_ids`), pero no hasta qué **venta** de cada celular. «Mi carga» (QOE-11) y el
stock compartido (QOE-15) necesitan saber, por celular, qué ventas suyas ya restó el PC para no restarlas dos veces.

## Definición (sin tablas nuevas)
Cada celular numera sus ventas 1, 2, 3… (`imported_workday_sales.source_local_id`, ya existe).
- **N = `applied_through`**: el tramo continuo 1..N donde TODAS las ventas están importadas. Lo corta el primer hueco
  (una jornada que aún no llegó) o la primera venta rechazada. Si falta la 1, N = 0: no se afirma nada.
- **M = `known_max`**: la venta de número más alto que el PC conoce de ese celular (importada o rechazada).
- **`not_applied`** = ventas conocidas por encima de N que aún no están aplicadas = (M − N) − (aplicadas por encima de N).
Es deliberadamente conservador: un N demasiado bajo nunca oculta una venta sin aplicar.

## Dos usos
1. **Pantalla del PC (siempre, solo lectura):** «Andrés: el inventario incluye hasta la venta 41 de 45 (faltan 4 por
   incluir)» en la tarjeta de estado de sincronización (comando `get_applied_progress`).
2. **Contrato con el celular (APAGADO):** campo aditivo `applied_through: { deviceId: N }` en el inventario.
   Se emite SOLO si `APPLIED_THROUGH_ENABLED` es `true` (hoy `false`): con la capacidad apagada el archivo es
   idéntico al de antes (hay prueba). Al encenderlo hay que anunciar la capacidad `appliedThrough` en
   `agenda.json` (mismo patrón que `rolePerDay`) y que el celular la lea; hasta entonces nadie lo lee.
   El valor se calcula en la MISMA transacción REPEATABLE READ que las existencias del inventario.

## Cómo lo usará el celular (cuando exista)
`cubierta(venta) = venta.local_id ≤ applied_through[miDispositivo] ∧ venta ∉ unapplied_sale_ids` (además de la regla
actual por jornada). Al llegar un inventario con otro `snapshot_id`, el contador de QOE-15 se reinicia a lo vendido
por encima de N.

## Pruebas
`tests/applied_progress_integration.rs`: tramo continuo, hueco, rechazada, falta la 1, varios celulares; el inventario no
trae el campo apagado y sí encendido. Unitarias de `progress_of`. Vitest de las frases de la pantalla.

## No hecho / siguiente
Anunciar la capacidad en `agenda.json` y encender `APPLIED_THROUGH_ENABLED` — con el APK integrado (QOE-11/15).
