# Diseño: rol por día (ROL-01..04) — una persona vendedor un día y entregador otro

Fecha: 2026-12-23 · Agente de diseño, **solo lectura**. Base: `wt-pc-integracion`, `wt-movil-integracion`. **[V]** = leído (archivo:línea). **[S]** = supuesto.
Relacionado: `BACKLOG-GRANDE` §33, `DISENO-RUTAS-POR-DIA-2026-12-23.md`, `DISENO-ENTREGADOR-CONTRATO-2026-12-23.md`.

## 0. Decisiones por defecto (resumen)

1. **Hoy el rol es UNO por persona y se deduce, no se guarda:** `deliverer` si el trabajador tiene fila en `agenda_driver_links`, si no `seller` (`agenda/service.rs:277-280`, `agenda/publish.rs:146`). `field_workers.role` (`046_field_team.sql:9`, «Vendedor de ruta») es **solo una etiqueta de texto libre** y no se toca.
2. **El rol por día se guarda en tabla nueva** `worker_day_roles(worker_id, weekday 1..7, role)` con `role ∈ {seller, deliverer, both}`. **Sin fila = rol base de hoy.** Migración aditiva (número a pedir al coordinador; no 089 a ciegas).
3. **Contrato:** capacidad `rolePerDay` (apagada por defecto, no viaja apagada) y campo aditivo en la raíz de `agenda.json`: `dayRoles: {"1":"deliverer",…}` (solo días con fila). `role` de la raíz **se queda** (`plan.rs:158` `AgendaFile.role`, `agenda.ts:33`; valores `seller|deliverer`) como rol base para el celular viejo.
4. **Nunca se ocultan entregas por rol.** Se siguen publicando según las rutas del entregador (`driver_deliveries`, `service.rs:156`); si un día tiene entregas pero el rol dice `seller`, el celular lo trata como `both` y el PC avisa del conflicto.
5. **Ventas y nómina NO cambian de modelo:** la atribución es por quien firmó la jornada (`workday_sales_imports.worker_id`), no por el rol del día ni por la tienda (`payroll/service.rs:605-640`). Comisión por persona (`payroll_profiles.receives_commission/commission_bps`, `service.rs:312-335`; base `ventas − devoluciones + ajustes`, `calc.rs:428`). Día de reparto = 0 ventas = 0 comisión de venta. Tarifa por entrega o % distinto por rol: **opción apagada** (§6).
6. Una persona = **un celular, un usuario**. El modo manual del celular es **local** y no viaja.

## 1. Cómo funciona hoy (evidencia)

| Tema | Evidencia |
|---|---|
| Rol en la agenda publicada | `AgendaFile.role` (`plan.rs:158`); `build_file(worker_id, role, …)` (`plan.rs:280`); `outputs_with` pasa `if driver.is_some() {"deliverer"} else {"seller"}` (`publish.rs:146`). |
| Vista PC | `AgendaView.role` (`service.rs:277-282`); pantalla Entregas → Agenda (`Deliveries.tsx:48`, `AgendaTab.tsx`). |
| Matriz 1–7 | `worker_agenda_items.weekday 1..7` (`068_worker_agenda.sql:14`), `weeks["1".."7"]`; entregas por fecha → día (`service.rs:270-273`). Un trabajador **vinculado** ya recibe a la vez plantilla de visitas y entregas (`publish.rs:127-146`): los datos ya permiten mezclar; lo rígido es la **etiqueta** `role`. |
| Celular y rol | `AgendaRole` (`agenda.ts:8`); `parseAgenda` exige `role` válido (`agenda.ts:137`); `useAgendaRole()` (`components/informes/useAgendaRole.ts:8`); usos en `WorkerMobilePortal.tsx:108-109` (sección informes), `:448` («Mis entregas de hoy» vs «Nueva venta»), `:471-474` (texto Agenda, ocultar «Registrar visita»), `:659` (`InformesTabs role`). |
| Atribución de ventas | `imported_workday_sales` → `workday_sales_imports.worker_id` (`041_workday_import.sql`), usado por nómina (`payroll/service.rs:609-640`) y devoluciones (`:37-65`). Fiado sin trabajador usa el dueño de la tienda (`fiados/service.rs:331`), no el rol. |
| Nómina | `payroll_profiles` (`service.rs:328-334`), `commission_amount` (`calc.rs:331`), `compute_line` (`calc.rs:428-445`). Períodos guardan sus cifras (INSERT `service.rs:505`: `sales_count, sales_total, commission_base…`) [S: reglas de cierre en `088_nomina_periodos.sql` sin revisar]. |
| Tiendas | `route_assignments` (PK `customer_id`): dueño fijo, ni día ni rol. |

## 2. ROL-01 — Modelo y contrato

### 2.1 PC (datos)
```sql
CREATE TABLE worker_day_roles (
  worker_id  TEXT     NOT NULL REFERENCES field_workers(id) ON DELETE CASCADE,
  weekday    SMALLINT NOT NULL CHECK (weekday BETWEEN 1 AND 7),
  role       TEXT     NOT NULL CHECK (role IN ('seller','deliverer','both')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (worker_id, weekday)
);
```
Día 1–7 como 068/061. Quitar un día = borrar la fila. Reglas de `save_day_role` (transacción, `FOR UPDATE` del trabajador):
* `deliverer`/`both` exige vínculo en `agenda_driver_links`; si no: «Vincúlalo primero a un entregador». (No se auto-crea el entregador.)
* `seller` con entregas ya programadas ese día: se **permite** con `warning`.
* Idempotente (upsert), auditoría `agenda.day_role` (patrón `audit_repo` de otros comandos).
* Al desvincular al entregador se borran sus filas `deliverer/both`.

### 2.2 Contrato `agenda.json`
Capacidad `rolePerDay` (patrón `relay_auto_link`: `CAP_ROLE_PER_DAY: u8 = 0`, `skip_serializing_if = "is_off"`). Campo en la raíz **solo con la capacidad encendida y ≥ 1 fila**:
```json
{ "version": 1, "workerId": "W-ana", "role": "seller", "updatedAt": "2026-12-24T05:00:00Z",
  "dayRoles": { "1": "deliverer", "2": "deliverer" },
  "weeks": { "1": [], "2": [], "3": [], "4": [], "5": [], "6": [], "7": [] },
  "capabilities": { "fiados":1, "saleEdits":1, "returnAttribution":1, "regret":1, "relayAutoLink":1, "rolePerDay":1 } }
```
* Claves `"1".."7"`, valores `seller|deliverer|both`; ausente = ese día usa `role`.
* **`role` base para el celular viejo:** `seller` si hay al menos un día vendedor (o sin fila y sin vínculo); `deliverer` solo si **todos** los días efectivos son entregador. Razón: un APK viejo con `deliverer` oculta «Nueva venta»/«Registrar visita» (`WorkerMobilePortal.tsx:448,474`) y la persona no podría vender. [S: confirmar que `AgendaSection` muestra `DeliveryActions` por `kind` y no por rol; el QoE §9 lo sugiere.]
* Celular: clave fuera de 1..7, valor desconocido o `dayRoles` no objeto → se ignora esa clave/campo (nunca tumba la agenda).
* La huella incluye `dayRoles`; apagado, el archivo es **idéntico byte a byte**.

### 2.3 Celular: tipos
`type DayRole = AgendaRole | 'both'` (no se amplía `AgendaRole`). `Agenda.dayRoles?`. Función pura `effectiveRole(agenda, weekday, hasDeliveriesToday, caps)`:
1. `rolePerDay` apagada → `agenda.role`.
2. `dayRoles[weekday]` si existe, si no `agenda.role`.
3. Si es `seller` y hoy hay entradas `delivery` → `both`.
4. `deliverer` sin entregas hoy → sigue `deliverer` con «Sin entregas hoy» y enlace «Hoy también vendo».

## 3. ROL-02 — Pantalla del PC
* En `AgendaTab.tsx` (288 líneas), cabecera de **cada día**: selector **Vendedor / Entregador / Ambos / Como siempre**. Cada cambio con `useAction`/`ActionButton` y mensaje («Martes: Entregador»).
* Comando `set_worker_day_role(workerId, weekday, role | null)` junto a `save_agenda_day` (`handlers.rs:13-56`, registro en `lib.rs`). `AgendaView` incluye `dayRoles` (aditivo).
* Insignias de conflicto: «Entregador sin entregas programadas», «Vendedor con N entregas», «Entregador sin vínculo».
* Día Entregador: visitas plegadas (no se borran). Reglas de `write_day` (`service.rs:403-418`) no cambian.
* En la UI llamar a la etiqueta `field_workers.role` «Cargo» y a esto «Qué hace cada día».

## 4. ROL-03 — Celular: modo del día
* `useTodayRole()` (la `useAgendaRole` queda como envoltura para no tocar tests, p. ej. el mock de `WorkerMobilePortal.tienda.dom.test.tsx:33`): agenda + capacidad guardada + día Colombia (`weekdayNumber`, `agenda.ts:185`) + entregas de hoy.
* `WorkerMobilePortal.tsx` (puntos de §1): `seller` y `deliverer` como hoy; **`both`** muestra «Mis entregas de hoy» **y** «+ Nueva venta», sin ocultar «Registrar visita».
* **Cambio manual** «Hoy trabajo como…»: local (`meta` con `{day, role}`, caduca al cambiar la fecha Colombia); no viaja ni afecta nómina.
* Rótulo «Hoy: Entregador» en Inicio y aviso si el modo cambió respecto a ayer. Botones con feedback, texto en rem.
* Celular viejo: ignora `dayRoles`/capacidad y ve el `role` base.

## 5. Atribución de ventas y entregas
* **Venta:** de quien firmó la jornada; independiente de `weekday` y `worker_day_roles`. Cero cambio en `workday_import`, `fiados`, `sales_by_worker`.
* **Entrega:** `delivery_results.worker_id` = quien la registró; no se compara con el rol (si se equivoca el rol, no se bloquea; el PC avisa).
* Cambiar el rol de un día pasado en el PC **no reescribe** nada ya registrado.
* La tienda compartida entre trabajadores por día (RUTAS R-8) es aparte y sigue sin construirse.

## 6. Nómina: comisión por rol (ROL-04)
**Por defecto (sin cambio de modelo ni de cálculo):** comisión = `commission_bps` de la persona sobre **sus ventas** del período (`calc.rs:428-445`); días de reparto aportan 0 de venta; salario base y proración igual que hoy (`payroll_settings.proration_method`). No cambia ningún período cerrado.

**Opciones apagadas (solo si el dueño las pide):**
* **O-1 Tarifa por entrega:** `payroll_profiles.delivery_fee` (centavos, default 0) × entregas `delivered` únicas por `id` en `delivery_results` del período (las parciales cuentan 1). Línea propia en el desglose y texto (`calc.rs:497-522`). Tamaño L (dinero).
* **O-2 % distinto por rol:** exige guardar el rol efectivo con la jornada (`role_at_import` en `workday_sales_imports`), si no cambiar hoy el rol altera días pasados. **Recomendación: no hacerlo.**

Pruebas de nómina: (1) 2 días entregador + 3 vendedor = misma comisión que un vendedor con las mismas ventas; (2) cambiar roles de días no altera el total del período; (3) venta en día `deliverer` (modo `both`) sí comisiona; (4) redondeo exacto (casos 1.851.900 / 1.851.851 de `calc.rs:580-584`); (5) si se hace O-1: 31 entregas × tarifa, reenvío del mismo resultado no duplica.

## 7. Pruebas de contrato cruzado
1. PC golden: apagada = agenda actual idéntica; encendida sin filas = idéntica salvo `"rolePerDay":1`; con filas → `dayRoles` exacto; huella estable.
2. `role` base: 2 entregador + 5 vendedor → `seller`; 7 entregador → `deliverer`; sin vínculo → `seller` y `deliverer` rechazado al guardar.
3. Fixtures compartidos (`agenda-rolePerDay-on.json`, `agenda-old.json`): `dayRoles` válidos; clave `"9"` ignorada; valor `"x"` ignorado; `dayRoles: []` ignorado.
4. `effectiveRole` (vitest): tabla (4 roles × con/sin entregas × capacidad on/off); medianoche Colombia 23:59 vs 00:01; modo manual caduca.
5. jsdom: `both` muestra las dos tarjetas; `seller` con entregas hoy muestra «Mis entregas»; `deliverer` sin entregas muestra vacío con enlace.
6. BD: upsert idempotente; `deliverer` sin vínculo falla; desvincular limpia; borrar trabajador en cascada.
7. APK viejo + PC nuevo (con/sin capacidad) y PC viejo + APK nuevo: rol único de hoy.

## 8. Riesgos
* **Medio:** APK viejo con `role` base `seller` ve «Nueva venta» un día de reparto (inofensivo, algo confuso).
* **Medio:** conflicto rol vs rutas de entrega → regla «nunca ocultar» + insignia en PC.
* **Medio (dinero):** expectativa de comisión distinta por rol → aclararlo en pantalla de nómina; O-2 solo con rol congelado.
* **Bajo:** huso/medianoche: siempre hora Colombia (`weekdayNumber`).
* **Bajo:** confusión `field_workers.role` vs rol por día (etiquetas distintas en la UI).
* **No probado:** nada se compiló ni ejecutó; sin pantalla real ni Android.

## 9. Pasos y tamaños
| # | Paso | Dónde | Tamaño | Depende |
|---|---|---|---|---|
| R1 | Migración `worker_day_roles` (número a pedir) + servicio/comando/auditoría + pruebas BD | PC (Rust) | M | número |
| R2 | `CAP_ROLE_PER_DAY` (apagada), `dayRoles` en `AgendaFile`/`build_file`/`outputs_with`, `role` base, goldens | PC | M | R1 |
| R3 | `AgendaTab`: selector por día + insignias; `AgendaView.dayRoles` | PC (TS) | M | R1 |
| R4 | `pcCapabilities.ts` (`rolePerDay`), `agenda.ts` (`dayRoles`), `effectiveRole`, fixtures | Celular (TS) | S | fixtures de R2 |
| R5 | `useTodayRole`, modo `both`, cambio manual, rótulo en `WorkerMobilePortal` | Celular | M | R4 |
| R6 | Pruebas cruzadas (§7) y nómina (§6); encender `CAP_ROLE_PER_DAY=1` | ambos | M | todo |
| R7 (opcional) | Tarifa por entrega (O-1) | PC | L | decisión del dueño |

Orden: R1 → R2 → R4 → R3/R5 → R6. R4/R5 pueden avanzar con fixtures. ROL no depende de QOE-10 para funcionar, pero conviene **QOE-10 primero** para que el modo entregador de un vendedor tenga algo útil que mostrar.

## 10. Por confirmar con el dueño (valor por defecto ya elegido)
1. ¿Comisión distinta al repartir? → **No** (mismas ventas = misma comisión); tarifa por entrega solo si la pide.
2. ¿Modo «Ambos»? → **Sí**, por día en el PC y manual en el celular.
3. ¿Un día entregador conserva sus visitas? → **Sí**, plegadas.
