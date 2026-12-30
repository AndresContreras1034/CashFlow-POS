# T4 — Inventario y compras de una semana: simulación y cruce con la auditoría de «inactivo»

Base de lectura: PC `feat/pc-integracion` (b77679d). Solo lectura; no ejecuté código ni pruebas.
Marcas: **[verificado: archivo:línea]** · **[deducido]** · **[supuesto]**. Las cifras de ejemplo son mías.
Documento cruzado: `AUDITORIA-INVENTARIO-INACTIVO-2026-12-23.md` (rama traspaso-docs). La llamo «la auditoría» y cito sus hallazgos como F1…F13.

## Qué leí (y qué no)
Leído: `suppliers/receive.rs` (80-310), `stocktake/service.rs` (255-365), `inventory/service.rs` (560-667), `sales/workday_import/mod.rs` (`resolve_target`, 1585-1630 y búsqueda de `is_active`), y búsquedas puntuales de `is_active` en `inventory/import.rs` y `inventory/repository.rs`. La auditoría completa hasta §6.
NO leído: el flujo «Registrar compra» de `supplier_purchases.rs` (solo `ensure_lines_linked`, ver T1), `purchase_lists.rs`, `stocktake/repository.rs`, `inventory/repository.rs` en lo que hace `apply_stock_adjustment`/`apply_stock_entry`, ni ninguna pantalla TypeScript.

## 1. Estado de los hallazgos de la auditoría en b77679d
Solo re-verifiqué los que se podían comprobar con una búsqueda; el resto lo tomo de la auditoría tal cual.
| Hallazgo | Estado en b77679d | Evidencia |
|---|---|---|
| F1 Venta offline de un producto desactivado se acepta en silencio | **SIGUE ABIERTO** | `resolve_target` busca por `barcode`, `sku` o `id` sin filtrar activos [verificado: workday_import/mod.rs:1589-1593]; el archivo no contiene la palabra `is_active` [verificado: búsqueda sin resultados] |
| F3 Etiquetas «Agotado/Bajo mínimo» ignoran `p.is_active` | **SIGUE ABIERTO** | los filtros de stock usan `v.is_active = TRUE` sin mirar el producto [verificado: inventory/repository.rs:256 y 308] |
| F4 Sin motivo, fecha ni autor al desactivar | **SIGUE ABIERTO** | ninguna columna `deactivated_at/by/reason` en todo `src-tauri` [verificado: búsqueda con 0 resultados] |
| F8 Importación Excel crea variantes activas bajo producto inactivo | **SIGUE ABIERTO** | `inventory/import.rs` no contiene `is_active` [verificado: búsqueda sin resultados] |
| F2, F5, F6, F7, F9-F13 | **no re-verificados** | tomados de la auditoría |
Conclusión: lo que la auditoría llama «función 0» (coherencia de inactivo) no se ha implementado todavía en esta rama.

## 2. Simulación de una semana (producto de ejemplo: «Chocolatina», stock del sistema 100)

### Caso A — Entrega parcial del proveedor
Se pide a un proveedor 200 unidades; el lunes llegan 120 y el resto «el jueves».
- Al recibir, el celular o el PC registran la cantidad recibida por línea (0 a `MAX_QTY`); las líneas con 0 se saltan [verificado: receive.rs:213-224 y 100-104].
- Tras recibir, la lista queda en estado `received` y ya no se puede recibir otra vez («Esta lista ya fue recibida») [verificado: receive.rs:175-177 y 303-306].
- **Consecuencia:** las 80 unidades pendientes NO quedan como pendiente de recepción. El jueves, cuando llegan, no hay forma de recibirlas en la misma lista; hay que crear otra compra. Se pierde la relación «pedido vs recibido».
- La función no compara lo recibido con lo pedido: solo exige entre 0 y el máximo [verificado: receive.rs:100-104]. Una entrega de 250 sobre 200 pedidos se acepta sin aviso [deducido: no leí dónde guarda la cantidad pedida, pero este código no la consulta].
- Si una línea llega sin costo (`unit_cost` vacío), el stock entra pero el costo promedio no cambia y el total de la compra no la cuenta [verificado: receive.rs:241-268].
- El costo promedio ponderado usa el stock previo mínimo 0, así que con stock negativo toma el costo nuevo [verificado: receive.rs:128-131].
- Hallazgo 🟡: **no existe «recepción parcial / saldo pendiente»**. Propuesta: estado `partially_received` con las cantidades pendientes, y alerta si lo recibido ≠ lo pedido.

### Caso B — Ajuste de inventario a mitad de día
10:00: el dueño cuenta 85 y el sistema dice 90; ajusta a 85. A las 14:00 llega la jornada de un vendedor con ventas de la mañana.
- Reglas: se exige motivo siempre; subir el stock solo con «Corrección de conteo» u «Otro» y «Otro» pide nota [verificado: inventory/service.rs:589-600 y 647-667].
- `adjust_stock` lee la variante FUERA de la transacción y decide con esa lectura (`actual_stock == variant.stock` y la regla de subida) [verificado: inventory/service.rs:583-600]. Después bloquea y aplica el valor ABSOLUTO [verificado: inventory/service.rs:611-616]. Una venta o entrada que ocurra entre la lectura y el bloqueo hace que la decisión use un stock viejo; el resultado final igual queda en 85 pase lo que pase. 🟢 (ventana corta).
- **Riesgo real 🟡:** las ventas que el celular hizo ANTES de las 10:00 pero se importan a las 14:00 restan de nuevo sobre un stock que ya las incluía (el conteo físico de las 10:00 ya no las tenía). Resultado: faltante contado dos veces (85 → 85 − ventas). [deducido: depende de que la importación descuente stock al importar; la auditoría confirma que el stock baja al importar, F1.]
- Mitigación sugerida: avisar al ajustar «hay N jornadas por importar de este producto» o mostrar ventas pendientes.

### Caso C — Conteo físico que no cuadra
Conteo de una categoría: 40 productos; 3 sin contar; 1 con diferencia de −50 unidades de un producto caro.
- Al aplicar, el ajuste por línea es `stock_actual + (contado − stock_al_contar)`, que tolera ventas hechas durante el conteo [verificado: stocktake/service.rs:314-315].
- Las líneas sin contar no se tocan y **aplicar no obliga a contarlas todas**: solo calcula cuántas faltaron [verificado: stocktake/service.rs:295 y 296-310; no hay error si `uncounted > 0`].
- No hay umbral ni segunda confirmación para diferencias grandes: −50 unidades se aplican igual que −1 [verificado: no existe condición en 310-343; el ajuste usa siempre `CountCorrection`].
- El mismo riesgo del caso B (ventas offline no importadas) aplica al conteo.
- El conteo solo cubre productos ACTIVOS [verificado por la auditoría §2; no re-verificado] y `counted_stock` es entero, así que no soporta «media caja» hasta la venta fraccionada.
- Hallazgos: 🟡 aplicar un conteo con diferencias grandes o líneas sin contar sin advertencia; 🟡 conteo y ajuste ignoran jornadas pendientes de importar.

### Caso D — Producto desactivado que tiene ventas viejas
El martes el dueño desactiva «Chocolatina»; el celular de un vendedor sigue con el inventario del lunes.
- En el PC no se puede vender ni comprar; el historial no se pierde y reactivar es seguro (según la auditoría §2).
- El celular desactualizado puede venderlo y el PC lo acepta, bajando el stock sin avisar: **F1 sigue abierto** [verificado: workday_import/mod.rs:1589-1593]. La búsqueda de presentaciones tampoco filtra `is_active` ni `for_sale` [verificado: workday_import/mod.rs:1605-1608].
- Sin motivo, fecha ni autor de la desactivación: no se puede responder «¿por qué se apagó y cuándo?» (F4 abierto).
- El stock que quedaba desaparece de valor del inventario, faltantes y conteo (F2, de la auditoría).
- **Hallazgo nuevo 🟡 (no está en la auditoría): ambigüedad de códigos.** `resolve_target` busca `barcode = $1 OR sku = $1 OR id::TEXT = $1` y exige exactamente una coincidencia; si hay dos, rechaza la venta como «identifica más de una variante» y queda reintentable [verificado: workday_import/mod.rs:1589-1598 y 1626-1628]. Un código interno numérico corto (p. ej. «1001») choca con la variante cuyo `id` es 1001: la venta queda rechazada hasta que alguien corrija los datos, y se reintenta en cada importación. [deducido: la probabilidad depende de si se usan códigos numéricos cortos; no lo comprobé en datos reales.]

## 3. Qué sigue abierto (resumen)
| Prioridad | Qué | Dónde |
|---|---|---|
| 🔴 | F1: venta de un desactivado desde celular viejo se acepta y baja el stock sin avisar | workday_import/mod.rs:1589 |
| 🟡 | Recepción parcial inexistente (Caso A) | receive.rs:175, 303 |
| 🟡 | Ajuste/conteo ignora ventas pendientes de importar (Casos B y C) | inventory/service.rs:611; stocktake/service.rs:314 |
| 🟡 | Aplicar un conteo sin umbral ni aviso de líneas sin contar | stocktake/service.rs:295, 310-343 |
| 🟡 | Ambigüedad barcode/sku/id en la importación de ventas (nuevo) | workday_import/mod.rs:1589-1598 |
| 🟡 | F3, F4, F8 (siguen abiertos) | ver §1 |
| 🟢 | Lectura previa fuera de la transacción en `adjust_stock` | inventory/service.rs:583-600 |

## 4. Decisiones que le faltan al dueño
1. ¿Una entrega parcial deja el resto «pendiente» o se cierra la compra? ¿Se avisa si lo recibido supera lo pedido?
2. Venta de un producto desactivado desde un celular viejo: ¿aceptar y avisar (recomendado por la auditoría) o rechazar?
3. ¿Un conteo con diferencia grande necesita segunda confirmación? ¿Desde qué monto o porcentaje?
4. ¿Se puede aplicar un conteo con productos sin contar?
5. ¿Los códigos internos numéricos cortos están permitidos o deben tener un prefijo que no choque con los id?
6. Las decisiones 1-5 de la auditoría §6 (apagar variantes con el producto, códigos reutilizables, vencimientos, dónde se cuenta).

## 5. Qué NO pude comprobar
El flujo «Registrar compra» completo, dónde se guarda la cantidad pedida, `apply_stock_entry/adjustment`, lo que muestra la pantalla de conteo (la auditoría dice que no existe en el PC), y el comportamiento real con datos.
