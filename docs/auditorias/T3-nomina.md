# T3 — QoE de nómina y comisiones: 5 vendedores, 1 semana, casos raros

Base de lectura: PC `feat/pc-integracion` (b77679d). Solo lectura; no ejecuté código ni pruebas.
Marcas: **[verificado: archivo:línea]** · **[deducido]** · **[supuesto]**. Las cifras de ejemplo son MÍAS (simulación), con moneda sin decimales y comisión del 3 %.

## Qué leí (y qué no)
Leído: `payroll/calc.rs` (líneas 1-310), `payroll/service.rs` (36-92, 455-725 y 775-933: devoluciones, ventas por trabajador, fiado, armado de líneas y cierre), `payroll/edit_adjustments.rs` (80-240) y la migración 080.
NO leído: `payroll/handlers.rs`, `save_profile`/`save_settings`, `mark_paid`, la pantalla de nómina (TypeScript), `sale_edits/apply.rs` (de donde sale `base_delta`; el coordinador ya lo verificó: relativo al total actual) ni el flujo de importación de jornadas.

## 1. Cómo calcula el código hoy (lo que hay que saber para juzgar los casos)
- Pago = sueldo base prorrateado + comisión. Nada más [verificado: calc.rs:276 `total_pay: base_amount + commission`].
- Comisión = % × base de comisión; base = ventas − devoluciones + ajustes por edición, con piso en 0 [verificado: calc.rs:264]. La comisión se redondea una vez al final [verificado: calc.rs:197-201].
- «Ventas» = suma de `sales.total` de ventas con estado `completed`, atribuidas por la jornada importada del celular, por FECHA DE LA VENTA en la zona horaria del negocio [verificado: service.rs:462-484].
- «Devoluciones» = devoluciones `confirmed` de ventas aún `completed`, por FECHA EN QUE SE CONFIRMA la devolución, de la vendedora que hizo la venta [verificado: service.rs:36-44 y 51-70].
- El fiado pendiente es «solo informativo: no entra en ningún cálculo» [verificado: service.rs:491-492].
- Cerrar una liquidación guarda una foto (snapshot) con todos los números; después manda lo guardado, no lo que diga la base hoy [verificado: service.rs:700-720]. No se puede cerrar un período que no terminó [verificado: service.rs:803-807] ni cruzar períodos de una misma persona [verificado: service.rs:842-856].

## 2. Los 5 vendedores y los casos raros (simulación)
Datos de partida (semana lun-dom, comisión 3 %, sin sueldo base para simplificar):
| Vendedor | Ventas de la semana | Caso raro |
|---|---|---|
| V1 | 1.000.000 | edición de una venta DESPUÉS de cerrar la liquidación |
| V2 | 800.000 | devolución parcial |
| V3 | 600.000 | parte de las ventas es fiado, cobrado la semana siguiente |
| V4 | 500.000 | pide un anticipo a mitad de semana |
| V5 | 700.000 | su jornada del viernes llega el martes siguiente |

| # | Caso | Esperado (lo razonable) | Lo que el código haría | Estado |
|---|---|---|---|---|
| 1 | V1: se cierra la liquidación (comisión 30.000) y luego se edita una venta de 200.000 a 150.000 | la próxima liquidación descuenta 3 % de 50.000 = 1.500 | Se registra un ajuste de −50.000 que entra en la base de la PRÓXIMA liquidación: base = ventas − devoluciones − 50.000, comisión baja 1.500. La liquidación cerrada no se toca [verificado: service.rs:639-653; migración 080:40-56] | ✅ cubierto |
| 1b | V1 deja de cobrar comisión o se da de baja antes de esa próxima liquidación | el ajuste debería verse y resolverse | Sin comisión «no se consumen: siguen pendientes» [verificado: service.rs:644-651]. Si además se da de baja y no tiene ventas, su línea se OMITE antes de leer los ajustes [verificado: service.rs:631-634] y el ajuste queda invisible para siempre | 🟡 hueco |
| 2 | V2: devuelve parcialmente 100.000 de una venta de 300.000 | comisión baja 3 % de 100.000 = 3.000 | Se resta la devolución confirmada en el período en que se confirma [verificado: service.rs:36-44]. Si el período donde se confirma tiene menos ventas que devoluciones, la base queda en 0 y el exceso se pierde, no se arrastra [verificado: calc.rs:261-264] | ✅ / 🟡 el exceso no se arrastra |
| 2b | V2: la devolución se confirma después de cerrar el período de la venta | afecta el período donde ocurre | Es lo previsto («se descuentan cuando ocurren») [verificado: service.rs:40-42]; no reabre el período viejo | ✅ decisión del dueño (ver §4) |
| 3 | V3: vende 200.000 al contado y 400.000 a fiado; el fiado se cobra la semana siguiente | depende de la política | La comisión se calcula sobre el total vendido (600.000), cobre o no [verificado: service.rs:462-484 usa `s.total`; el fiado solo se muestra, 491-492]. Si el fiado nunca se cobra, la comisión ya se pagó | 🟡 decisión del dueño |
| 4 | V4: anticipo de 100.000 a mitad de semana | el anticipo se descuenta del pago | **No existe.** No hay campo, tabla ni descuento: el pago es sueldo + comisión [verificado: calc.rs:276; búsqueda de «anticipo/adelanto/advance/deducción» en el módulo de nómina y las migraciones: sin resultados] | 🔴 falta |
| 5 | V5: la jornada del viernes llega el martes, con la semana ya liquidada | la comisión de esas ventas llega en algún momento | Las ventas se asignan por FECHA DE LA VENTA (viernes), es decir al período ya cerrado. La liquidación cerrada manda lo guardado, así que esas ventas nunca suman [verificado: service.rs:700-720]. El único ajuste automático es por EDICIONES, no por ventas tardías [deducido: `register_applied_edit` solo se dispara con una edición aplicada] | 🔴 hueco |
| 5b | V5: al cerrar, la jornada tenía ventas rechazadas por reintentar | aviso al cerrar | Sí: se agrega una advertencia a la liquidación («la cifra de ventas podía estar incompleta») [verificado: service.rs:858-864]. Pero una jornada que nunca llegó no se cuenta [deducido: `pending_by_worker` solo mira jornadas ya recibidas, 549-570] | 🟡 parcial |

## 3. Hallazgos ordenados
1. 🔴 **No hay anticipos ni descuentos** (caso 4). Hoy hay que llevarlos fuera del sistema y el pago calculado no coincide con lo entregado. Riesgo de pagar de más o de olvidar un descuento.
2. 🔴 **Ventas que llegan después del cierre no pagan comisión** (caso 5). La liquidación cerrada queda con su foto vieja y nadie ve la diferencia. [verificado: service.rs:700-720; `register_applied_edit` se limita a ediciones, edit_adjustments.rs:149-151.] Propuesta: detectar ventas con fecha dentro de un período ya liquidado y generar un ajuste pendiente igual que las ediciones.
3. 🟡 **Ajuste de edición atrapado** (caso 1b): si la vendedora sale o pierde la comisión, su ajuste queda pendiente y su línea puede ocultarse [verificado: service.rs:631-634]. Propuesta: mostrar un aviso «ajustes pendientes de personas sin liquidación» y decidir si se perdonan.
4. 🟡 **Exceso de devoluciones se pierde** (caso 2): el piso de 0 aplica por período, sin arrastre [verificado: calc.rs:261-264]. Es favorable a la persona; decisión del dueño.
5. 🟡 **Comisión sobre lo vendido, no sobre lo cobrado** (caso 3).
6. 🟢 **Cierre de una venta que se anula después de liquidar**: [supuesto] el total pagado queda como está y no hay ajuste; no lo comprobé (solo cuentan ventas `completed`, service.rs:38-39 y 477).
7. 🟢 `prorated_salary` devuelve 0 en silencio si la división falla (`unwrap_or(0)`) [verificado: calc.rs:194]; con días entre 1 y 366 validados es improbable.

## 4. Decisiones que le faltan al dueño
1. ¿La comisión se paga sobre lo VENDIDO o sobre lo COBRADO? (fiados que nunca se cobran).
2. ¿Qué pasa con una venta que llega tarde a un período ya liquidado: se paga en la siguiente liquidación (propuesta) o no se paga?
3. ¿Los anticipos se descuentan del pago? ¿Con tope? ¿Se pueden pagar en cuotas?
4. Si las devoluciones de un período superan las ventas, ¿se pierde el exceso (hoy) o se arrastra al siguiente?
5. ¿Las devoluciones de ventas de períodos anteriores se descuentan en el período actual (hoy) o en el de la venta original?
6. ¿La comisión se calcula sobre el total con impuestos? [supuesto: `s.total` puede incluir impuestos; la función de cálculo reutiliza `tax_on_net`; no lo comprobé.]
7. Una persona dada de baja con ajustes pendientes: ¿se perdonan, se cobran o se liquidan aparte?
8. Pagar mitad de semana a una vendedora con sueldo mensual: ¿días comerciales (hoy por defecto 7/15/30) o días reales del calendario?

## 5. Qué NO pude comprobar
La pantalla real de nómina; qué hace `mark_paid`; cómo se atribuye una venta cuando dos celulares la trajeron; el caso de anulación posterior al cierre (hallazgo 6).
