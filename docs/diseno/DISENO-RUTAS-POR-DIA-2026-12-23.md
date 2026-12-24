# Diseño: rutas por día, flujo del entregador y alta masiva de tiendas (RUTA-01/02/03)

Fecha: 2026-12-23 · Agente de diseño, **solo lectura** (no se editó código, no se compiló, no se tocó ninguna base ni repo del dueño).
Base leída: `wt-pc-integracion` (`feat/pc-integracion`) y `wt-movil-integracion` (`feat/movil-integracion`).
Evidencia: **[V]** = leído en el código (archivo:línea). **[S]** = supuesto / no se vio una pantalla real.

---

## 0. Resumen (lo que cambia la forma del trabajo)

1. **El concepto «ruta por día» YA EXISTE y viaja al celular.** Tabla `worker_agenda_items` (weekday 1–7, `visit`/`task`, `position`) en la migración 068, pantalla PC **Entregas → Agenda**, y `agenda.json` con `weeks["1".."7"]`. El celular ya ordena por la ruta de hoy (`routeOrder.ts`, QOE-03). Lo que el dueño llama «las rutas son por día» está **a medias**, no ausente.
2. **Lo que falta no es una tabla nueva sino tres cosas concretas:** (a) el celular **ordena** por la ruta de hoy pero **no filtra** («solo las de hoy»); (b) una tienda tiene **un solo dueño fijo** (`route_assignments`, PK `customer_id`), así que «lunes la atiende Ana, martes Luis» es imposible; (c) armar la agenda de un día es **tienda por tienda** y exige asignar antes la tienda en otra pantalla (Trabajadores).
3. **No existe importación de clientes/tiendas** (ni CSV ni pegado). Sí existe un molde excelente para copiar: la importación de proveedores (`suppliers/import.rs`, vista previa + aplicar atómico + idempotente).
4. **El entregador:** el PC ya deriva entregas de `sales.delivery_date + delivery_route_id` y el celular ya marca Entregado / No entregado (+ cobro). Le faltan **los renglones del pedido**, carga total del camión, entrega parcial, teléfono/mapa por parada y un resumen de cierre. Nada de eso viaja hoy en `agenda.json`.
5. **El municipio no es una columna:** va al final de `customers.address` (`src/utils/municipios.ts:1-5`). La plantilla CSV y el importador deben respetarlo (o se rompen los filtros por municipio del celular).

---

## a) Cómo está modelado hoy

### a.1 Tablas y migraciones del PC

| Qué | Dónde | Detalle |
|---|---|---|
| Trabajadores de ruta | `migrations/046_field_team.sql:6-15` `field_workers(id TEXT, name, role, is_active)` | `id` = el del celular. |
| **Asignación tienda→trabajador** | `046_field_team.sql:18-22` `route_assignments(customer_id PK, worker_id, assigned_at)` | **PK = `customer_id`: una tienda, un solo trabajador, siempre, sin día.** |
| Ausencias | `046:24-28` `field_absences(worker_id, day)` | por fecha, no por día de semana. |
| **Plantilla semanal del vendedor** | `068_worker_agenda.sql:11-30` `worker_agenda_items(id, worker_id, weekday 1..7, kind visit/task, store_id, text, position, active)` | Único `uq_agenda_visit_per_day (worker_id, weekday, store_id)` (:28): la misma tienda puede estar en varios días, una vez por día. |
| Entregadores | `061_delivery_routes.sql:12-22` `delivery_drivers` | no tienen celular propio salvo vínculo. |
| **Rutas de entrega por día** | `061:25-43` `delivery_routes(weekday, name, driver_id)` + `delivery_route_stops(route_id, customer_id, position)` | Ya es «por día», pero es para **entregas**, no para visitas de venta. |
| Día/ruta de entrega de una venta | `061:47-49` `sales.delivery_date`, `sales.delivery_route_id` | |
| Vínculo entregador↔celular | `068:34-38` `agenda_driver_links(driver_id, worker_id UNIQUE)` | |
| Resultado de entrega | `068:42-56` `delivery_results` (+ `078` rechazos) | «Solo se registra: no cambia importes ni stock». |

Migraciones libres: en el árbol existen `082, 084, 087, 088`; **faltan 083, 085, 086** (probablemente reservadas por otros agentes). El preámbulo dice que el coordinador asigna el número: **pedirlo, no tomar 089 a ciegas.**

### a.2 Comandos y pantalla (PC)

* `assign_route_store` (`lib.rs:618`) → `field_team/service.rs:365-425 assign_store`: asigna o desasigna **una** tienda a **un** trabajador (upsert por `customer_id`). Pantalla: **Trabajadores** → `StoreRoutes.tsx` (montado en `pages/Workers/Workers.tsx:374`), con mapa y chips por trabajador.
* Agenda: `get_agenda_overview`, `get_worker_agenda`, `save_agenda_day(workerId, weekday, items)`, `copy_agenda_day`, `link_agenda_driver` (`agenda/handlers.rs:13-56`). Pantalla **Entregas → Agenda** (`pages/Deliveries/Deliveries.tsx:48`, `AgendaTab.tsx`, 288 líneas): elegir trabajador, editar cada día, copiar día.
* **Regla que ata las dos pantallas:** `agenda/service.rs:403-418 write_day` rechaza guardar una visita si la tienda no está en `route_assignments` de ese trabajador («Asígnala primero en Trabajadores»). Y `publishable_template` (`service.rs:302-312`) solo publica visitas de tiendas aún asignadas a ese trabajador y activas.
* Rutas de entrega: pestaña «Rutas por día» (`Deliveries.tsx:196-313`), `set_route_stops`, `set_sale_delivery` (`deliveries/service.rs:441-499`), `list_sales_for_delivery` (:501, últimas 200 ventas de 60 días).

### a.3 Cómo viaja al celular (nombres de campos)

Dos canales, ambos ya existentes:

1. **Qué tiendas son del trabajador (fijo, sin día):** `inventory_snapshot.route_stores[]` = `{customer_id, worker_id, name, address, notes, phone, latitude, longitude}` (`workday_import/snapshot.rs:42-52`; consulta en `:180-194`, **solo `route_assignments`**). El celular lo lee y filtra por `assignments[store.id] === workerId` (`wt-movil…/src/utils/routeStores.ts:23-35 getAssignedStores`; usado en `pages/Sales/Sales.tsx:88-91` y `components/workers/WorkerMobilePortal.tsx`).
2. **Qué toca cada día:** `configuracion/<worker>/agenda.json` (`agenda/plan.rs:158-183 AgendaFile`): `{version:1, workerId, role:'seller'|'deliverer', updatedAt, weeks:{"1".."7":[{id, kind:'visit'|'task'|'delivery', storeId, storeName, text, saleId, saleRef, amountDue, position}]}, returnValidations?, saleEditDecisions?, deliveryResultStates?, relay?, capabilities:{fiados,saleEdits,returnAttribution,regret,relayAutoLink?}}`. Contrato: `docs/AGENDA-TRABAJADORES.md`. Parser del celular: `utils/agenda.ts:128-180` (valida, tope 200 por día / 1000 total, nunca tumba el archivo por una entrada mala).

### a.4 ¿Existe día de semana / ruta / «visita»?

**Sí a los tres:**
* Día: `weekday` 1=lunes…7=domingo en 068 y 061; el celular lo calcula con `weekdayNumber(day)` en hora Colombia (`utils/agenda.ts:185-188`).
* Ruta: `delivery_routes` (entregas) y `agenda` (visitas).
* Visita: `kind:'visit'` en la agenda y `visits[]` en la jornada (`workday_visits`, `041_workday_import.sql:44`).

**Lo que el celular hace hoy con eso:** `useRouteOrder` (`hooks/useRouteOrder.ts:13`) saca los `storeId` de las visitas de **hoy**; `StorePicker` (`components/sales/StorePicker.tsx:96-107`) y «Mis tiendas» (`WorkerMobilePortal.tsx:134-145`) **ordenan** por ellas (`pickStores`, `utils/storePicker.ts:15-31`) y ofrecen «Siguiente negocio» (`nextRouteStore`, `routeOrder.ts:34`). **Nunca ocultan** las tiendas de otros días.

---

## b) Cambio MÍNIMO y compatible para «rutas por día»

La primera pregunta del dueño es «¿lunes ≠ martes?». Con lo que ya hay se puede hacer **en dos pasos de riesgo casi cero**, dejando la tabla nueva para solo si de verdad hace falta compartir tiendas entre trabajadores.

### b.1 Nivel 1 — sin migración ni contrato nuevo (recomendado primero)

* **Celular:** en `StorePicker` y en «Mis tiendas», conmutador **«Hoy (N) / Todas»**. «Hoy» = `routeIds` (ya calculado, `useRouteOrder`); sin agenda o sin visitas hoy → el conmutador no aparece y todo queda como hoy. Por defecto «Hoy» solo cuando `routeIds.length > 0`; el vendedor siempre puede pasar a «Todas» (vender a una tienda fuera de plan es normal). Cambios: `utils/storePicker.ts` (parámetro `onlyIds`), `StorePicker.tsx`, `WorkerMobilePortal.tsx`. Pruebas vitest de `pickStores` + jsdom del conmutador. **No toca el contrato JSON.**
* **PC:** en `AgendaTab` un botón **«Agregar tiendas al día…»**: selector múltiple (búsqueda + filtro por municipio) de las tiendas del trabajador, que se agregan al final del día (reusa `save_agenda_day`, que ya valida y es idempotente). Y **«Asignar y agregar»**: si la tienda no es de ese trabajador, ofrecer asignarla en el mismo gesto (hoy son dos pantallas). Sin comando nuevo si se encadena `assign_route_store` + `save_agenda_day` en una sola acción `useAction`.
* Con esto, «Ana: lunes tiendas A-F, martes G-L» ya es posible y el celular de Ana ve solo lo de hoy.

### b.2 Nivel 2 — «misma tienda, otro trabajador otro día» (solo si el dueño lo confirma; ver Decisión 1)

Aquí sí hace falta cambiar el modelo, porque `route_assignments` tiene un dueño único y `write_day`/`publishable_template` lo exigen.

**Migración aditiva `NNN_rutas_por_dia.sql`** (número pedido al coordinador; aditiva, sin tocar `route_assignments`):

```sql
CREATE TABLE route_day_assignments (
  customer_id INT  NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  worker_id   TEXT NOT NULL REFERENCES field_workers(id) ON DELETE RESTRICT,
  weekday     SMALLINT NOT NULL CHECK (weekday BETWEEN 0 AND 7),  -- 0 = todos los días
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (customer_id, worker_id, weekday)
);
CREATE INDEX idx_rda_worker_day ON route_day_assignments (worker_id, weekday);
-- Un día concreto de una tienda lo atiende un solo trabajador; 0 no puede coexistir con otro trabajador el mismo día:
-- se valida en el servicio (transacción + FOR UPDATE por customer_id), no con CHECK.
-- Backfill: INSERT … SELECT customer_id, worker_id, 0 FROM route_assignments  (conserva el comportamiento de hoy).
```

(La pregunta del dueño dijo día 0–6; el resto del código usa **1–7** (068/061, `weekdayNumber`). Mantener 1–7 y usar **0 = todos los días** evita dos convenciones de día. Decidirlo aquí y no cambiarlo.)

**PC:**
* `route_assignments` queda como «dueño por defecto» (compatibilidad: sigue alimentando a celulares viejos). `assign_store` pasa a escribir **también** la fila `weekday=0` (misma transacción).
* `snapshot.rs:180-194`: `route_stores` sigue igual **(un celular viejo recibe exactamente lo de hoy)** y se agrega, **solo con la capacidad encendida**, un campo aditivo por tienda `days: [1,3,5]` y filas extra para las tiendas que el trabajador atiende en días sueltos aunque no sea su dueño por defecto. Ojo: `SnapshotStore.worker_id` hoy es único por tienda; para el caso compartido hay que emitir **una fila por (tienda, trabajador)** y el celular debe tolerar el mismo `customer_id` con otro `worker_id` (hoy `assignments[store.id]` es un `Record<string,string|null>`: **un solo trabajador por tienda** → hay que verlo en `useStoreAssignments`, que no está en `hooks/`; buscar su definición con `grep -rn "useStoreAssignments" wt-movil-integracion/src` antes de estimar).
* `agenda/service.rs:403-418 write_day` y `:302-312 publishable_template`: cambiar `route_assignments` por `route_assignments ∪ route_day_assignments (worker, weekday o 0)`.
* **Capacidad `routesByDay`**, apagada por defecto: `agenda/capabilities.rs` (patrón de `CAP_RELAY_AUTO_LINK`, :38-47): `pub const CAP_ROUTES_BY_DAY: u8 = 0;`, campo en `Capabilities` con `#[serde(skip_serializing_if = "is_off")]` (:62-64) → **apagada no viaja y la huella de la agenda no cambia**; test que fije el JSON exacto (como `publishes_the_agreed_object`, :82-89). Se enciende en una sola línea cuando el celular que la entiende esté integrado.

**Celular:**
* `utils/pcCapabilities.ts:7-52`: agregar `routesByDay: boolean` (fuera de `CAPABILITY_NAMES`, como `fractionalSales`/`relayAutoLink`, para no cambiar el resumen de sincronización); `NO_CAPABILITIES` y `ALL_CAPABILITIES` en `false`; `parseCapabilities` lo lee con `flag('routesByDay')`.
* **Filtro de «tiendas de hoy»:** `weekdayNumber(colombiaDay(now))` ∈ `store.days` (si `days` ausente o vacío = todos los días). Con `routesByDay` apagada o PC viejo, `days` se ignora → comportamiento de hoy. La agenda por día (`weeks`) sigue siendo la fuente del **orden**.

**Compatibilidad hacia atrás (comprobar en pruebas):**
| Caso | Resultado esperado |
|---|---|
| Celular viejo + PC nuevo | Ignora `days` y la capacidad (campos aditivos; `parseEntry` ignora lo desconocido). Ve todas sus tiendas como hoy. |
| Celular nuevo + PC viejo | Sin `capabilities.routesByDay` → apagada → no filtra. |
| Capacidad apagada | `agenda.json` byte a byte igual que hoy (huella idéntica). |
| Tienda compartida (A lunes, B martes) | Cada celular recibe la tienda solo si es suyo ese día **y** la capacidad está encendida; con la capacidad apagada, solo el dueño por defecto. |

**Riesgos:** (1) ventas: `sales.customer_id`/`workday_visits` hoy suponen un dueño; una venta de Luis a una tienda de Ana no debe romper la atribución (la venta lleva `worker_id` de la jornada, no del dueño: **verificar** en `workday_import` antes de construir). (2) Nómina/comisión por tienda (si se calcula por `route_assignments`, `grep -rn route_assignments src-tauri/src/modules/payroll` dio 0, pero revisar `fiados/service.rs` y `sales/workday_import/mod.rs`, donde sí aparece). (3) `delete_worker`/`field_team/service.rs:284-301` mueve tiendas al borrar: debe mover también `route_day_assignments`.

**Tamaño:** Nivel 1 = **S+S** (celular S, PC S). Nivel 2 = **L** (migración + snapshot + capacidad + celular + pruebas de BD).

---

## c) Alta masiva de tiendas

**¿Existe importación CSV de tiendas/clientes? NO.** Verificado: no hay comando ni pantalla de importación en `modules/customers/` (solo `create_customer`, `update_customer`, `set_customer_active`, `list_customers`, `service.rs:161-245`) ni botón en `pages/Customers/Customers.tsx`. Las únicas importaciones existentes son de **proveedores** (`modules/suppliers/import.rs`, comandos `preview_supplier_import`/`apply_supplier_import`, `lib.rs:770-771`; UI `components/suppliers/SupplierImportDialog.tsx`) y de **inventario** (`components/inventory/ImportInventoryModal.tsx`). Por eso **no se creó `PLANTILLA-TIENDAS-ZONA.csv`**: el enunciado pedía «formato EXACTO que el importador espera» y no hay importador; un archivo ahora sería una promesa falsa. La plantilla propuesta va al final de esta sección y se guarda como archivo cuando el importador exista (o dígame y la dejo como propuesta rotulada).

### Propuesta de pantalla: «Importar tiendas» (Clientes → botón junto a «Nuevo cliente»)

Copia del patrón de proveedores (`import.rs:1-12`): **vista previa que no escribe nada → aplicar atómico**, mismo análisis en ambos pasos, tope `MAX_IMPORT_ROWS=2000`/1 MB.

* Entrada: pegar texto o abrir `.csv` (separador `,` `;` o tab, con o sin encabezado).
* Columnas: `nombre,direccion,barrio,municipio,telefono,notas,trabajador,dias`. Obligatoria solo `nombre`.
* Cada fila se normaliza con la misma `normalize()` de `customers/service.rs:49-` (límites 150/50/2000) y se guarda `address = "<direccion>, <barrio>, <municipio>"` (**el municipio va al final**, `utils/municipios.ts`; si `municipio` viene vacío se usa el municipio por defecto elegido en la pantalla, no inventar uno).
* Vista previa por fila: **nueva / ya existe / duplicada en el archivo / con error (motivo)**. «Ya existe» = mismo nombre (sin mayúsculas/tildes) **y** mismo teléfono o misma dirección (no hay UNIQUE por nombre: `024_customers.sql` solo tiene UNIQUE por documento). Una fila con error ⇒ no se aplica nada (igual que proveedores).
* Idempotencia: volver a aplicar el mismo archivo no duplica (clave = nombre normalizado + dirección normalizada). Cliente existente **no se modifica** (solo se reporta).
* Opcional, mismo gesto: `trabajador` (id o nombre de `field_workers`) ⇒ `route_assignments`; `dias` (`1,3,5` o `L,X,V`) ⇒ visitas en `worker_agenda_items`. Si es mucho para un primer paso, queda para el paso R-6 y primero solo se crean tiendas.
* Botones: ActionButton con feedback (requisito 1 del preámbulo); auditoría `customer.import` con conteos (patrón `audit_repo` de `import.rs`).
* **No toca la base real del dueño:** se prueba con BD de pruebas (`probar-bd.mjs`); al dueño se le entrega el archivo/plantilla y él pulsa «Importar» cuando quiera. El importador nunca corre solo.

### Plantilla propuesta (25 tiendas ficticias, zona genérica «Zona Demo»; se guardará en `PLANTILLA-TIENDAS-ZONA.csv` solo cuando exista el importador con estas columnas)

```csv
nombre,direccion,barrio,municipio,telefono
Tienda La Esperanza,Calle 1 # 2-01,Centro,Zona Demo,3000000001
Tienda El Progreso,Calle 1 # 3-02,Centro,Zona Demo,3000000002
Minimercado San José,Carrera 2 # 4-03,Centro,Zona Demo,3000000003
Tienda Doña Rosa,Carrera 2 # 5-04,Centro,Zona Demo,3000000004
Supermercado Las Palmas,Calle 3 # 6-05,Las Palmas,Zona Demo,3000000005
Tienda Don Pedro,Calle 3 # 7-06,Las Palmas,Zona Demo,3000000006
Abarrotes El Vecino,Carrera 4 # 8-07,Las Palmas,Zona Demo,3000000007
Tienda La Rebaja,Carrera 4 # 9-08,Las Palmas,Zona Demo,3000000008
Minimercado Buen Precio,Calle 5 # 10-09,Villa Nueva,Zona Demo,3000000009
Tienda El Sol,Calle 5 # 11-10,Villa Nueva,Zona Demo,3000000010
Tienda Los Álamos,Carrera 6 # 12-11,Villa Nueva,Zona Demo,3000000011
Abarrotes La Economía,Carrera 6 # 13-12,Villa Nueva,Zona Demo,3000000012
Tienda Santa Ana,Calle 7 # 14-13,Santa Ana,Zona Demo,3000000013
Minimercado El Ahorro,Calle 7 # 15-14,Santa Ana,Zona Demo,3000000014
Tienda La Fortuna,Carrera 8 # 16-15,Santa Ana,Zona Demo,3000000015
Supermercado El Trébol,Carrera 8 # 17-16,Santa Ana,Zona Demo,3000000016
Tienda San Rafael,Calle 9 # 18-17,San Rafael,Zona Demo,3000000017
Abarrotes Doña Luz,Calle 9 # 19-18,San Rafael,Zona Demo,3000000018
Tienda El Mirador,Carrera 10 # 20-19,San Rafael,Zona Demo,3000000019
Minimercado La Colina,Carrera 10 # 21-20,San Rafael,Zona Demo,3000000020
Tienda La Alameda,Calle 11 # 22-21,La Alameda,Zona Demo,3000000021
Tienda Mi Barrio,Calle 11 # 23-22,La Alameda,Zona Demo,3000000022
Abarrotes El Camino,Carrera 12 # 24-23,La Alameda,Zona Demo,3000000023
Tienda La Unión,Carrera 12 # 25-24,La Alameda,Zona Demo,3000000024
Supermercado Central Demo,Calle 13 # 26-25,La Alameda,Zona Demo,3000000025
```

(Teléfonos `300000000x` son inexistentes a propósito; ninguno pertenece a una persona.)

**Tamaño:** importador PC (Rust + diálogo React) = **M**; extensión a trabajador/días = **S** adicional. **Riesgo de contrato JSON: ninguno** (solo crea clientes; el celular los recibe por `route_stores` cuando se asignan).

---

## d) El flujo del entregador: qué hay y qué falta

### d.1 Qué hay hoy [V]

* PC: se programan ventas con día + ruta (`deliveries/service.rs:441-499`); `driver_deliveries` (`agenda/service.rs:156-192`) deriva, en orden de parada (`delivery_route_stops.position`), las ventas de las rutas del entregador para **hoy y 6 días**, con `amount_due` = total − pagos − fiado activo; las ya `delivered` salen del archivo (`publish.rs:131-135`).
* Publicación: `kind:"delivery"` con `{saleId, saleRef, storeId, storeName, amountDue}` (`plan.rs:124-134, 90-103`); id determinista `delivery_uuid` (:71-78) ⇒ estable entre publicaciones.
* Celular: «Mis entregas de hoy» = `AgendaSection` + `DeliveryActions.tsx` (Entregado + «Cobré el total» / No entregado + motivo); resultado `deliveryResults[]` dentro de la jornada firmada; el PC lo guarda idempotente por `id` (`results.rs`, `delivery_results`), con rechazos visibles (`deliveryResultStates`).

### d.2 Qué le falta [V + S]

| # | Falta | Por qué importa |
|---|---|---|
| E1 | **Renglones del pedido** (producto × cantidad): `DeliveryEntry`/`PublishedItem` no los llevan; el celular solo ve «Pedido #123 · A cobrar $X» | No sabe qué cargar ni qué entregar. Es **la** brecha del rol. |
| E2 | **Carga total del camión** del día (suma por producto) | Armar el camión en la mañana. Se calcula en el celular a partir de E1 (sin contrato extra). |
| E3 | **Entrega parcial** («faltó 1 caja»): solo existe `delivered`/`not_delivered` | Hoy se escribe en la nota y no queda dato. |
| E4 | Teléfono y «Abrir en Maps» por parada | `phone`/coordenadas están en `route_stores` pero la fila de entrega no las usa. |
| E5 | **Resumen de cierre** (entregadas, no entregadas y motivo, cobrado vs por cobrar) | No hay resumen; el dueño ya lo pidió (QOE-10). |
| E6 | **Qué ventas pasan a entrega**: el PC lista las últimas 200 ventas de 60 días y se programan una a una; una venta hecha **en el celular** debería poder nacer «para entregar» | Es el eslabón «falta lo del entregador para entregar eso»: el vendedor vende hoy, el entregador lleva mañana. Hoy esa decisión la toma a mano el administrador en el PC. |
| E7 | **Rutas de entrega ligadas a las rutas por día**: `delivery_routes` y la agenda de visitas son dos plantillas independientes del mismo día | Duplica trabajo; ideal: al programar una entrega, sugerir la ruta del día para esa tienda. |
| E8 | La entrega «solo se registra»: no descuenta stock ni deuda | Decisión de producto (ver Decisión 3). |

### d.3 Pasos de implementación (cada paso se integra solo)

Quién: **PC** = agente PC, **CEL** = agente celular. Tamaño S ≤ 1 día · M 2–4 · L > 1 semana.

| Paso | Qué | Quién | Tam. | Contrato JSON | Pruebas | Riesgo |
|---|---|---|---|---|---|---|
| **R-1** | «Hoy / Todas» en selector de tienda y «Mis tiendas» (b.1) | CEL | S | ninguno | vitest `pickStores`, jsdom conmutador, sin agenda = igual | Bajo. Vender fuera de plan debe seguir posible. |
| **R-2** | «Agregar tiendas al día» + «Asignar y agregar» en `AgendaTab` (b.1) | PC | S | ninguno | vitest del selector; BD: `save_agenda_day` con tienda sin asignar | Bajo. |
| **R-3** | **Importar tiendas** (preview/apply, c) sin trabajador/días | PC | M | ninguno | BD: idempotencia, duplicado en archivo, fila inválida ⇒ nada se aplica, tope de filas; unitaria del parser (`;`, tab, BOM, comillas) | Medio-bajo: duplicados por nombre; mitigado por la vista previa. |
| **R-4** | `items` en `delivery` (E1) + carga del camión (E2) + teléfono/Maps (E4) | PC primero, luego CEL | M + M | **Aditivo**: `items:[{name, qty, qtyMilli?}]` en `PublishedItem` (`skip_serializing_if` vacío) y `phone` en `delivery`; sin capacidad nueva (campo ausente = como hoy) | PC: golden JSON con y sin items, huella estable, tope de tamaño (agenda ≤ 512 KB: `MAX_AGENDA_BYTES`, `agenda.ts:65`; 200 entregas × 10 renglones cabe, **medirlo**); CEL: `parseEntry` tolera ausentes, orden por producto, cantidades fraccionadas (`qtyMilli`, ver `DISENO-VENTA-FRACCIONADA`) | Medio: tamaño del archivo y que un celular viejo ignore el campo (lo hace: `parseEntry` construye solo campos conocidos). |
| **R-5** | Entrega **parcial** (E3): `deliveryResults[].items:[{saleItemRef, deliveredQty}]` + `status:'partial'` | PC + CEL | M + M | **Con capacidad `partialDelivery` apagada por defecto** (un PC viejo rechazaría `status` desconocido: `plan.rs:188-192` solo acepta `delivered`/`not_delivered`) y migración aditiva a `delivery_results` (columna `partial JSONB NULL`) | validación Rust (no puede exceder lo pedido), idempotencia por `id`, PC viejo no recibe `partial` | **Alto**: dinero cobrado vs lo entregado; no cambiar importes aquí, solo registrar. |
| **R-6** | Resumen de cierre del entregador (E5) | CEL | S | ninguno (usa `deliveryResults` locales) | vitest del cálculo, redondeo exacto de pesos | Bajo. |
| **R-7** | Alta masiva con trabajador/días (importador R-3 ampliado) | PC | S | ninguno | BD con `route_assignments` y `worker_agenda_items` | Bajo. |
| **R-8** | Rutas por día **compartidas** (b.2): migración + `routesByDay` | PC + CEL | L | Aditivo + capacidad apagada | BD, golden JSON apagado == hoy, matriz de compatibilidad de b.2 | **Alto**: atribución de ventas y nómina. Solo si el dueño lo pide (Decisión 1). |
| **R-9** | «Para entregar» desde el celular (E6): casilla en la venta + `deliveryRequest` en la jornada | PC + CEL | L | **Contrato nuevo** (capacidad `deliveryRequest`), idempotente por `(device_id, sale local_id)` | BD, doble envío, fuera de orden | Alto; depende de la Decisión 2. |

**Orden de integración recomendado:** R-1 → R-2 → R-3 → R-4 → R-6 → R-7 → (R-5, R-8, R-9 según decisiones). R-1/R-2/R-3 son independientes entre sí y ya dan el 80 % de lo que pidió el dueño (rutas por día usables + tiendas cargadas para asignar).

**Reglas de calidad a no olvidar** (preámbulo): feedback visible en todo botón nuevo, rem, escala (nada que recorra miles de ventas por tienda: el selector múltiple de R-2 debe filtrar en memoria sobre las tiendas del trabajador, ≤ cientos), idempotencia en todo lo que viaja, capacidades para PC/APK viejos.

---

## Qué NO se verificó

* Ninguna pantalla real; no se ejecutó nada. Los tiempos S/M/L son estimación, no medición.
* `useStoreAssignments` (el hook del celular que arma `assignments`/`stores`) no está en `hooks/`; no se leyó su definición. Es **condición previa** de R-8 (soportar el mismo `customer_id` con dos trabajadores).
* No se revisó cómo `workday_import` atribuye una venta/visita a un trabajador cuando la tienda es de otro (clave para R-8), ni si nómina/comisión usa `route_assignments`.
* No se verificó si hay migraciones 083/085/086 reservadas en otras ramas (`wt-*`): solo se vio que faltan en el árbol.

## Decisiones que SÍ requieren al dueño (máximo 3)

1. **¿Una misma tienda puede ser de dos trabajadores distintos según el día?** (Ana lunes, Luis martes.) Si **no**, basta R-1+R-2 (cada tienda con un trabajador, y cada trabajador reparte las suyas por día). Si **sí**, es R-8 (L, riesgo alto en ventas/nómina).
2. **¿Quién decide que un pedido va «para entregar»?** (a) solo el administrador en el PC, como hoy (cero cambio de contrato); (b) el vendedor lo marca en el celular al vender (R-9, contrato nuevo).
3. **¿Una entrega parcial debe cambiar plata o stock, o solo quedar registrada?** Recomendación por defecto: **solo registrada** (como hoy, E8) y que el administrador ajuste a mano; cambiar importes automáticamente es el cambio de mayor riesgo del plan.
