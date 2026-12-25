# Diseño: reportes de valor para el dueño (CashFlow POS) — 2026-12-23

Solo diseño. Nada de esto está construido. Código leído en `wt-pc-integracion` (rama `feat/pc-integracion`), solo lectura. Rutas relativas a esa carpeta salvo que se diga otra cosa.

Negocio de referencia: distribuidor de dulces por ruta, 3 vendedores, ~50 ventas/día cada uno, 3 años, ~156.000 ventas / ~550.000 líneas. El dueño decide cuatro cosas: **qué comprar, a quién cobrar, quién rinde, qué no se mueve.**

Convención: «bps» = puntos básicos (10.000 = 100 %), como en `reports/range.rs` (`share_bps` L89, `margin_bps` L110, `change_bps` L78). Todo dinero es `BIGINT` en la unidad mínima de la moneda (`currency_decimals` 0 o 2 en `app_settings`).

---

## 0. Hallazgos del esquema que condicionan todo (verificados)

1. **`sales` NO tiene vendedor.** Columnas reales: `id, customer_id, subtotal, tax, discount, total, status('completed'|'cancelled'|'refunded'), notes, created_by, created_at` (`migrations/006_sales.sql` L8-21) + `idempotency_key` (015), `cash_session_id` (016), `courtesy_reason` (017), `cash_received/change_given` (018), `gross_semantics` (019), `voided_at/void_reason/voided_by` (021), `delivery_date/delivery_route_id` (061). La única atribución venta→vendedor es `imported_workday_sales (sale_id, device_id, source_export_id)` → `workday_sales_imports (device_id, export_id, worker_id)` (`041_workday_import.sql`). Así lo hace nómina en `modules/payroll/service.rs` L609-640 (`sales_by_worker`, con `DISTINCT i.sale_id, x.worker_id` porque una venta puede venir en dos jornadas). Las ventas hechas directo en el PC no tienen vendedor (`created_by` es texto libre de usuario).
2. **El fiado NO está ligado por llave a la venta.** `fiados.source_sale_id` es texto «informativo sin llave foránea» (`072_fiados.sql` L24-25). La venta guarda `total`, sus `sale_payments` suman solo lo pagado y la parte fiada es `total − SUM(sale_payments.amount)` (regla «pagado + fiado = total», `modules/sales/workday_import/mod.rs` L1117-1122). Los fiados nacen de `creditSales` de la jornada (`fiados/import.rs` L322).
3. **Las devoluciones NO modifican `sales`.** `sale_returns` (`063`) guarda `sale_id, return_date, reason_code, status('confirmed'|'voided'), total_value, total_tax, total_units`, y `sale_return_items (sale_item_id, variant_id, quantity_milli, destination 'restock'|'waste', value, tax)`. La venta sigue `completed` con su total original. Por eso los reportes actuales (KPIs, series, productos) **no restan devoluciones**: ventas «brutas de devoluciones». Motivos: `damaged, expired, order_error, store_closed, other` (+ `regret` solo en `seller_return_reports`, 077).
4. **Los informes de devolución del vendedor** (`seller_return_reports`, 067/077) traen `worker_id`, `reason_code`, `status`, `sale_id` enlazable, pero son *avisos* (pendiente/atendido/descartado): la devolución contable es `sale_returns`. El vendedor de una devolución confirmada se obtiene igual que en nómina: `sale_returns.sale_id → imported_workday_sales → workday_sales_imports.worker_id` (`payroll/service.rs` L44-70).
5. **Costo real por línea:** `sale_items.unit_cost` (BIGINT NULL; `020`) es el costo congelado al vender; `NULL` = sin costo conocido. Cantidad real = `sale_items.quantity_milli` (`082`; `quantity` INT queda por compatibilidad). `sale_items.subtotal` es el subtotal de línea; `sale_items.discount` y `.tax` por línea.
6. **Unidad de dinero y IVA:** `sales.total` incluye IVA; el código existente calcula ingreso neto como `total − tax` (`repository.rs` L442, L427) y reparte total e IVA de la venta entre sus líneas con redondeo acumulado para que la suma cuadre exacto (`ALLOCATED_ITEMS_CTES`, L132-209, con prueba de 2.000 casos L1267-1347). **Todo reporte nuevo por producto/categoría debe reutilizar esa asignación**, no inventar otra.
7. **Pagos:** `sale_payments (sale_id, method cash|card|transfer, amount>0, method_source 'explicit'|'default')` (006, 076). `default` = «Pagado sin método declarado» (ya se muestra aparte, L518-576). Abonos de fiado: `fiado_payments (fiado_id, amount, method, paid_at, received_by, status active|voided)`.
8. **Entregas:** `delivery_results (sale_id, worker_id, worker_name, status delivered|not_delivered, reason closed|absent|rejected|no_stock|other, at, collected, partial, partial_items)` (068, 091). Rutas: `delivery_routes(weekday,…)`, `delivery_route_stops`, `sales.delivery_route_id`, `route_assignments(customer_id→worker_id)` (046), `worker_agenda_items` (068), `worker_day_roles` (092), visitas `workday_visits(outcome invoiced|closed|no_sale|not_found|rescheduled, no_sale_reason)` (041).
9. **Compras:** `supplier_purchases(supplier_id, purchased_on, payment_status paid|pending, due_on, total, status confirmed|voided, debt_id)` y `supplier_purchase_items(variant_id, quantity, unit_cost, line_total, cost_before, cost_after)` (062); deuda en `debts`/`debt_overview` (014, vista L321). Entradas de stock en `inventory_movements(variant_id, movement_type, quantity_milli, unit_cost, created_at)` (003, 082).
10. **Límite duro de rango:** `MAX_RANGE_DAYS = 732` (`range.rs` L7) y `filter.validate()` lo aplica: hoy **no se puede ver 3 años de una vez**. Los reportes nuevos que miran «toda la historia» (clientes perdidos, última venta) no pueden usar ese filtro: necesitan su propia ventana o la tabla de resumen.
11. **Estado de migraciones en el árbol:** existen hasta 093; **faltan 083, 085, 086, 089 (`idx_iws_sale`, PERF-08), 094 (resumen diario, otro agente)**. Cualquier migración nueva de este plan la numera el coordinador (≥ 095), verificando que no exista.

---

## 1. Inventario: qué YA existe en el panel de Reportes

Pantalla: `src/pages/Reports/Reports.tsx` (294 líneas). Filtro global único: presets 7/30/90 días, 12 meses, año actual, año anterior (L37-44), fechas libres (L118-135), «Comparar con período anterior / año anterior» (L136-151). Cinco pestañas (L155-211): Resumen, Productos, Inventario, Obligaciones, Trabajadores. Un botón «Exportar CSV» por pestaña (`ReportCsvButton`, comando `save_report_csv`, `handlers.rs` L386-416, tope 20 MB, `utils/reportExport`). **No hay PDF.** Comandos registrados en `reports/router.rs`.

| # | Reporte (pestaña · archivo) | Qué responde | Fuente (repo `reports/repository.rs`) | Límite real |
|---|---|---|---|---|
| E1 | KPIs (Resumen · `DashboardTab.tsx` L301-) | ventas brutas, utilidad bruta, tickets, ticket medio, descuentos, IVA, cancelaciones, reembolsos, cortesías, ítems sin costo, comparado con período previo o año previo | `fetch_sales_kpis` L359-469 | Sin devoluciones restadas (hallazgo 3). Utilidad solo con ventas «totalmente costeadas». Comparación solo contra *un* período. 548 ms a 2 años (PERF-03) |
| E2 | Serie de ventas y utilidad (L333 «Ventas y utilidad») | tendencia por día (≤92 días) o mes | `fetch_sales_series` L471-516 | Solo día/mes; sin semana; sin superponer el año pasado; 500 ms a 2 años |
| E3 | Ventas por método de pago (L356) | efectivo/tarjeta/transferencia/«pagado sin método» | `fetch_sales_by_payment_method` L518-576 | **No muestra fiado** (solo lo pagado); tickets no aditivos en pago mixto |
| E4 | Actividad día×hora (L369) | cuándo se vende | `fetch_sales_heatmap` L578-613 | Solo cantidad y monto; sin vendedor |
| E5 | Cortesías y estados (L381) | regalado, costo de cortesías, anuladas, reembolsadas | dentro de E1 | Solo conteos; no dice quién ni por qué |
| E6 | Top productos (Productos · `ProductsTab.tsx` L286) | por unidades/ingreso/utilidad, con % del total | `fetch_top_products` L615-710 | Máx. 100 filas; sin margen acumulado ni clasificación ABC; 1.317 ms a 2 años (PERF-02) |
| E7 | Ventas por categoría (L360) | ingreso, utilidad, margen, participación | `fetch_sales_by_category` L712-777 | 1.928 ms a 2 años (PERF-01); sin evolución |
| E8 | Productos sin movimiento (L445) | con stock y sin ventas en el rango, ordenado por valor a costo; días desde última venta previa | `fetch_stale_products` L779-876 | Solo «sin ventas **en el rango elegido**»: si eliges 7 días casi todo parece parado; sin escalones de antigüedad; no sugiere acción |
| E9 | Valorización de inventario (Inventario · `InventoryTab.tsx` L281, L328) | valor a costo y a precio, margen potencial, por categoría, variantes sin costo, stock negativo | `fetch_inventory_valuation` L878-953 | Foto de hoy; sin histórico |
| E10 | Rotación (L426) | rotación (bps) y días de inventario | `fetch_inventory_turnover` L955-1026 + `inventory_days.rs` (mín. 28 días, 80 % de costo conocido, tope 3650) | Un solo número global/por categoría; no por producto |
| E11 | Alertas de stock (L475) | variantes con `stock <= stock_min`, días de cobertura, reposición sugerida | `fetch_stock_alerts` L1028-1113 | Reposición = `ceil(vendido en el rango − stock)`: no considera tiempo de entrega del proveedor ni estacionalidad ni lo ya pedido; solo variantes bajo mínimo (no detecta las que se acabarán antes del próximo pedido) |
| E12 | Obligaciones (Obligaciones · `PayablesTab.tsx` L301-492) | lo que **el negocio debe a proveedores**: resumen, antigüedad, por categoría, acreedores, próximos vencimientos | `debt_report.rs` (summary L72-100, aging L169, creditors L246, dues L278) | Es cuentas por **pagar**. **No existe reporte de cuentas por cobrar (fiados) en Reportes**; los fiados viven en `pages/Fiados` y `payments_calendar` solo cuenta vencimientos |
| E13 | Mejores clientes (backend `fetch_top_customers` L1132-1196, `fetch_customer_sales_split` L1207-1265) | top por ventas con participación | idem | Registrados en el router (`get_top_customers`, `get_customer_sales_split`) pero **ninguna pestaña los muestra** (grep en `src/components/reports`); sin frecuencia ni recencia |
| E14 | Trabajadores (`WorkerSalesTab.tsx`) | ventas recibidas por trabajador y mes (12 meses), ticket medio | `field_team` (`getWorkerSales`; SQL `field_team/service.rs` L620-630) | Ignora el filtro global de fechas; solo ventas y conteo: sin devoluciones, fiado, descuentos, visitas, entregas |
| E15 | Consejos IA (`AiAdviceCard`, módulo `insights`) | texto de consejos sobre contexto comercial | `reports/insights/*` | Depende de proveedor externo; no es reporte numérico verificable |
| E16 | Exportación | CSV por pestaña | `ReportCsvButton.tsx`, `save_report_csv` | Sin PDF; sin CSV por reporte nuevo |

Resumen de huecos: **cuentas por cobrar, vendedor/ruta, clientes en riesgo, comparación semanal, devoluciones, flujo de caja y entregas no tienen ningún reporte.** Y todos los reportes de ventas ignoran devoluciones.

---

## 2. Reglas de dinero comunes (aplican a los 12 reportes)

Para no repetir en cada ficha:

- **R-estado:** contar solo `sales.status = 'completed'`. `cancelled` y `refunded` fuera (igual que `fetch_sales_kpis`, que las cuenta aparte). Una anulación posterior debe cambiar el reporte: por eso, si se lee del resumen diario, el trigger debe restar en la anulación (ver §4).
- **R-cortesía:** `courtesy_reason IS NULL` para ingresos y tickets; el costo de las cortesías va a un renglón propio «regalado», no a utilidad de producto (patrón de L442-444).
- **R-IVA:** ingreso neto = `total − tax`; margen se calcula sobre ingreso neto. Si un reporte muestra «ventas» a secas, rotular «con IVA». Nunca sumar porcentajes ya redondeados: sumar centavos y dividir al final con `ratio_bps` (`range.rs`).
- **R-prorrateo por línea:** reutilizar `ALLOCATED_ITEMS_CTES` (L132-209) para ingreso por producto/categoría; la suma de líneas = total de la venta exacto.
- **R-costo:** `sale_items.unit_cost IS NULL` ⇒ línea «sin costo»: se cuenta aparte («N líneas sin costo») y la venta entera sale del margen (regla `fully_costed`, L19, L66). Nunca asumir costo 0.
- **R-devoluciones:** neto = bruto − `sale_returns` con `status='confirmed'`. Valor en `sale_returns.total_value` (incluye `total_tax`), por línea `sale_return_items.value/tax`. Fecha de la devolución = `return_date` (día de negocio) — decidir y rotular si se atribuye al día de la venta original o al de la devolución (recomendado: **al día de la devolución** para que el cierre de un día no cambie retroactivamente; el reporte de devoluciones usa `return_date`). Devoluciones `destination='restock'` recuperan costo (vuelve a stock); `waste` es pérdida: `value_at_cost = quantity_milli/1000 × sale_items.unit_cost`.
- **R-ediciones:** las ventas editadas desde el celular (`mobile_sale_edits`, `status='applied'`, 076) cambian la fila `sales`/`sale_items` en su lugar; lo que se lee es siempre el valor vigente. Las ediciones `en_revision`/`orphan` aún no aplican: no se cuentan. Riesgo: si hay resumen precalculado, aplicar una edición debe disparar el mismo recálculo (§4).
- **R-zona horaria:** día de negocio = `(created_at AT TIME ZONE app_settings.timezone)::DATE`; filtros con el patrón existente `created_at >= ($1::DATE::TIMESTAMP AT TIME ZONE $3) AND created_at < (($2::DATE+1)::TIMESTAMP AT TIME ZONE $3)` para aprovechar `idx_sales_created_at`.
- **R-redondeo:** enteros en unidad mínima; promedios con `divide_to_currency(valor, n, decimales)` (`types/money`, usado L446); porcentajes en bps con redondeo `ratio_bps` (mitad hacia afuera). Fórmulas con `NUMERIC` interno y `ROUND` una sola vez al final.
- **R-fraccionado:** cantidades en `quantity_milli` (÷1000 al presentar; unidades enteras = `/1000` con división entera solo para mostrar, nunca para acumular).
- **R-sin-vendedor:** ventas sin fila en `imported_workday_sales` se muestran como «Mostrador/PC (sin vendedor)», no se descartan, para que la suma por vendedor cuadre con el total de KPIs.
- **R-prueba:** cada reporte entrega una prueba que recalcula con SQL directo sobre las tablas base y compara **al centavo** (ver §5).

---

## 3. Los 12 reportes nuevos (priorizados)

Orden = valor para el dueño ÷ costo. Los **4 mejores** responden las cuatro decisiones: R1 cobrar, R2 comprar, R3 quién rinde, R4 qué no se mueve.

### R1 · Cuentas por cobrar: fiados envejecidos y riesgo por tienda  ★ (a quién cobrar)

- **Pregunta:** «¿Cuánto me deben, quién me debe, hace cuánto, y a quién ya no le debería fiar más?»
- **Datos:** `fiados (id, customer_id, store_name, worker_id, worker_name, credit_date, due_date, total, status)` y `fiado_payments (fiado_id, amount, paid_at, status)`; saldo = la expresión ya probada de `fiados/service.rs` ROW_SQL L160-176: `total − SUM(fiado_payments.amount WHERE status='active')`, solo `fiados.status='active'` (no `voided`) y saldo > 0.
- **Fórmula exacta:**
  - `saldo_i = f.total − COALESCE(SUM(p.amount) FILTER (p.status='active'),0)`
  - Edad = `hoy_negocio − f.credit_date` (días), o `hoy − f.due_date` para «vencido». Se propone envejecer por **fecha del fiado** (`credit_date`), porque `due_date` es opcional (`ck_fiados_due`): cubetas `0-7`, `8-30`, `31-60`, `60+`; columna aparte «vencido» si `due_date < hoy`.
  - Por tienda: `deuda_total = Σ saldo_i`; `max_dias = MAX(edad)`; `% mayor a 30 = Σ saldo(edad>30) / deuda_total`; `ratio_pago_historico = Σ abonos activos / Σ total` (de toda la historia de esa tienda); `ventas_12m` (de `sales` por `customer_id`) para comparar la deuda con lo que compra: `deuda / ventas_mensuales_promedio_12m` = «meses de compra que debe».
  - **Semáforo de riesgo (regla simple, editable):** Rojo si `saldo_60+ > 0` o `deuda/ventas_mensuales > 1,5`; Ámbar si `saldo_31-60 > 0` o hay saldo vencido; Verde resto. Mostrar siempre el **motivo** en texto («debe 2,4 meses de lo que compra»).
- **Filtros:** vendedor (`fiados.worker_id`), tienda, ruta (`route_assignments`), cubeta, solo vencidos, monto mínimo. **No usa el rango de fechas global** (es una foto de hoy): se rotula «Al día de hoy».
- **Vista:** 4 tarjetas por cubeta (monto + n.º de fiados + % del total), barra apilada, tabla de tiendas ordenada por riesgo, fila expandible con sus fiados y abonos. Botón «Copiar mensaje de cobro» por tienda (texto con monto y fecha).
- **Exportación:** CSV (tienda, vendedor, saldo por cubeta, días máx., último abono) y PDF «lista de cobro del día» agrupada por ruta/vendedor para imprimir.
- **Riesgos de dinero:** abonos anulados (`status='voided'`) excluidos; fiado anulado excluido; abonos que exceden no existen (trigger de 072 lo impide); fiados móviles con `customer_id NULL` (tienda aún no vinculada, `072` L17) → agrupar por `store_key/store_name` y marcar «sin vincular»; cuadre: `Σ saldos del reporte = total de la pantalla Fiados` (misma expresión); no mezclar con deudas a proveedores (`debt_overview`). Las ventas anuladas/devueltas **no** reducen el fiado automáticamente (no hay vínculo por llave): señalar fiados cuyo `source_sale_id` apunta a venta `cancelled`/con devolución como «revisar».
- **Pasos:** reutilizar ROW_SQL para no duplicar la lógica de saldo; el reporte nuevo agrega agrupación y cubetas.

### R2 · Qué comprar: reposición sugerida con cobertura y tiempo de entrega  ★ (qué comprar)

- **Pregunta:** «¿Qué debo pedir hoy, cuánto, y a quién, para no quedarme sin lo que sí se vende?»
- **Datos:** ventas por variante últimos N días (`sale_items.quantity_milli`, ventas `completed`, no cortesía, **descontando devoluciones `restock`** de `sale_return_items`), stock actual `product_variants.stock_milli`, `stock_min`, proveedor del producto (`081_proveedor_productos.sql`, tabla proveedor↔producto), última compra y plazo real de proveedor (`supplier_purchases.purchased_on` vs. fecha de ingreso en `inventory_movements` tipo `purchase` / `purchase_receipts` 093), pedidos en camino (`purchase_list_items` pendientes, 033/036).
- **Fórmula exacta (por variante):**
  - `venta_diaria = unidades_netas_N_dias / N` con N = 28 por defecto (28 días = mínimo que ya exige `inventory_days.rs` L20-26), calculada solo con **días con stock>0** si hay historial de movimientos (evita subestimar un producto que estuvo agotado).
  - `dias_cobertura = stock / venta_diaria` (misma idea que L1059-1062 pero sin el redondeo anticipado).
  - `plazo = lead_time_proveedor_dias` (mediana de las últimas 5 compras; por defecto 7) y `colchon = stock_min` o 3 días de venta.
  - `punto_pedido = venta_diaria × plazo + colchon`.
  - `cantidad_sugerida = CEIL( venta_diaria × (plazo + dias_objetivo) + colchon − stock − en_camino )`, mínimo 0, redondeada al múltiplo de empaque (`product_presentations`, 066, si existe).
  - `costo_estimado = cantidad_sugerida × variants.cost` (marcar «sin costo» si `cost=0`).
  - Urgencia: Rojo si `dias_cobertura < plazo`; Ámbar si `< plazo + 7`; Verde resto.
- **Filtros:** proveedor, categoría, urgencia, ventana de ventas (14/28/56 días), días objetivo (14 por defecto). Rango global no aplica a stock; sí a la ventana.
- **Vista:** tabla agrupada **por proveedor** (lista de compra lista para llamar), con total estimado por proveedor; tarjeta superior «Hoy conviene pedir N productos por $X, N se agotan antes de que llegue el pedido»; botón «Crear lista de compra» (alimenta `purchase_lists`, 033).
- **Exportación:** CSV por proveedor y PDF de pedido; la lista de compra interna ya existe en `modules/suppliers`.
- **Riesgos:** productos con cambio de estacionalidad (alerta si venta de últimos 7 días difiere >50 % de la de 28: mostrar ambas); ventas **fraccionadas** (`quantity_milli`); stock negativo (`stock_milli<0`) se trata como 0 y se avisa; variantes sin ventas ⇒ no sugerir (van a R4); costo 0 ⇒ costo estimado no se suma al total; no recomendar sobre ventas anuladas (excluidas por R-estado) ni de productos descontinuados (`is_active=false`).
- **Nota:** reemplaza y amplía E11 (la alerta actual solo mira variantes ya bajo mínimo).

### R3 · Rendimiento por vendedor, ruta y día  ★ (quién rinde)

- **Pregunta:** «¿Quién vende más, quién devuelve o fía más, quién visita y no vende, y qué rutas/días rinden?»
- **Datos y fórmulas (por `worker_id` y período):** atribución como en `payroll/service.rs` L609-640 (`DISTINCT sale_id, worker_id`):
  - `ventas = Σ total` y `tickets = COUNT(*)` de ventas `completed`, no cortesía; `ticket_medio = divide_to_currency(ventas, tickets)`.
  - `devoluciones = Σ sale_returns.total_value` confirmadas de sus ventas (L44-70) ⇒ `venta_neta = ventas − devoluciones`; `tasa_devolucion_bps = devoluciones/ventas`.
  - `fiado_otorgado = Σ (s.total − SUM(sale_payments))` de sus ventas (hallazgo 2) ; `% fiado = fiado/ventas`.
  - `descuentos = Σ sales.discount` y `% descuento = descuentos / (ventas + descuentos)` (R11 detalla).
  - `utilidad = Σ (total − tax − costo)` de ventas totalmente costeadas (R-costo).
  - Visitas: `COUNT(*) FROM workday_visits WHERE worker_id=…` por `outcome`; **efectividad = visitas con `outcome='invoiced'` / visitas totales**; motivos de no-venta (`no_sale_reason`).
  - Ventas por día de semana y por ruta: `EXTRACT(ISODOW FROM día_negocio)`; ruta por `sales.delivery_route_id` o `route_assignments`. Ventas por visita = `ventas / visitas`.
  - Efectivo vs caja: `workday_cash.difference` (= contado − esperado, 084) por jornada ⇒ «descuadres del período» por vendedor.
- **Filtros:** rango global, vendedor, ruta, día de la semana; comparar con período anterior.
- **Vista:** tabla comparativa de los 3 vendedores (una fila por vendedor, columnas ventas / neta / ticket / % devol. / % fiado / % desc. / efectividad / descuadre de caja) con barras en línea; debajo, heatmap vendedor×día de la semana y ranking de rutas. Resaltar con color el peor valor de cada columna y escribir una frase («Pedro devuelve 3× más que el promedio»).
- **Exportación:** CSV de la tabla; PDF una página «hoja de rendimiento del mes» por vendedor (útil para conversar con cada uno y complementa la liquidación de nómina).
- **Riesgos:** atribución solo para ventas importadas del celular (R-sin-vendedor para el resto); venta en dos jornadas ⇒ `DISTINCT` (si no, se cuenta doble: L615 de payroll); devolución asignada al vendedor de la **venta original**, no a quien la registró; ventas editadas ⇒ valor vigente; comparar cifras con `payroll_settlements.sales_total/returns_total` del mismo período: deben coincidir (prueba de cuadre natural). Comparar vendedores con distinta cantidad de días trabajados: dividir por días con ventas y mostrar ambos (`field_absences`, 046).
- **Nota:** reemplaza E14 y respeta el filtro global de fechas.

### R4 · Capital inmovilizado: lo que no se mueve, por antigüedad  ★ (qué no se mueve)

- **Pregunta:** «¿Cuánta plata tengo dormida en mercancía que no sale, en qué productos y desde cuándo, y qué hago con ella?»
- **Datos:** variantes activas con `stock_milli>0` (`product_variants`), `cost`, y **última venta de la variante en toda la historia** (no solo en el rango): `MAX(día_negocio)` sobre `sale_items → sales(status='completed')`. Fecha de la última entrada (`inventory_movements` tipo `purchase`/`initial_stock`) para no marcar como «parado» lo recién comprado.
- **Fórmula:**
  - `dias_sin_venta = hoy − max(ultima_venta, ultima_entrada_de_compra)` (si nunca se vendió, desde `variant.created_at`).
  - `valor_inmovilizado = ROUND(stock_milli × cost / 1000)` (misma fórmula que L794 y L885).
  - Escalones: `31-60`, `61-90`, `91-180`, `180+`. Capital inmovilizado = Σ valor de los escalones ≥ 61 (corte editable). `% del inventario` = capital / valor total a costo (E9).
  - Pérdida potencial si se liquida: `valor_a_costo − stock × (precio × (1 − descuento_sugerido))` mostrado solo cuando `cost>0`.
  - «Qué hacer»: 31-60 → ponerlo en promoción/combo (hay módulo `insights/combos.rs` y `promo.rs`); 61-90 → ofrecer descuento a las tiendas que lo compraron antes (lista de clientes que lo han comprado, `sale_items→sales.customer_id`); 90+ → liquidar o devolver al proveedor; **y no volver a pedirlo** (cruza con R2).
- **Filtros:** categoría, proveedor, escalón, mínimo de valor. Independiente del rango global (rotulado «Al día de hoy»); el rango sirve solo para el comparativo «hace 30 días tenía $X inmovilizado».
- **Vista:** tarjeta grande «Capital dormido: $X (N % del inventario)», barra apilada por escalón, tabla por producto con «días sin venta», valor, última venta, y botón «Ver quién lo compró».
- **Exportación:** CSV y PDF «lista de liquidación».
- **Riesgos:** `cost=0` ⇒ valor no confiable: se cuenta aparte (patrón `cost_missing`, L795, `total_without_cost`); stock negativo ⇒ excluido; producto de temporada ⇒ marcar con evento (`commercial_events`, 037) antes de llamarlo «muerto»; devoluciones `restock` recientes no cuentan como venta ni como entrada: ignorar; variantes inactivas excluidas.
- **Nota:** corrige el límite de E8 (hoy «sin ventas en el rango» da falsos positivos en rangos cortos).

### R5 · Rentabilidad por producto y categoría con costo real (ABC)

- **Pregunta:** «¿Qué productos me dejan plata de verdad, cuáles venden mucho y ganan poco, y dónde me está subiendo el costo?»
- **Datos:** `allocated_items` (R-prorrateo): `ingreso_neto = gross_alloc − tax_alloc`, `costo = unit_cost × quantity_milli / 1000`, solo `fully_costed`.
- **Fórmula:** `utilidad = ingreso_neto − costo`; `margen_bps = utilidad / ingreso_neto`; `aporte_bps = utilidad_producto / utilidad_total`; **ABC** por utilidad acumulada ordenada desc.: A hasta 80 %, B hasta 95 %, C resto; `utilidad_por_unidad = utilidad / unidades`; **deriva de costo** = `cost_actual (product_variants.cost) − promedio ponderado de sale_items.unit_cost del período` (si > 0, el precio quedó atrás); «vende mucho, gana poco» = percentil de unidades ≥ 75 y margen ≤ percentil 25. Restar devoluciones `waste` como costo perdido (R-devoluciones).
- **Filtros:** rango global, categoría, proveedor, ABC, «solo con costo». Comparar contra período anterior (variación de margen en puntos).
- **Vista:** tabla ordenable (extiende E6/E7), curva de Pareto, y una lista corta «Revisar precio de estos 5».
- **Exportación:** CSV completo (sin el tope de 100 filas de hoy), PDF resumen.
- **Riesgos:** líneas sin costo fuera del margen y reportadas aparte; descuentos por venta ya prorrateados; cortesías excluidas (su costo va a «regalado»); IVA excluido del ingreso; suma de productos = total del reporte de KPIs (prueba al centavo); `cost` actual cambia con compras (`supplier_purchase_items.cost_before/cost_after`): el margen histórico usa siempre `sale_items.unit_cost`, no el costo de hoy.

### R6 · Clientes que dejaron de comprar (o compran menos)

- **Pregunta:** «¿Qué tiendas compraban y ya no, y cuáles están comprando menos, para visitarlas antes de perderlas?»
- **Datos:** `sales` por `customer_id` (`idx_sales_customer`), `customers.created_at`, `route_assignments(customer_id→worker_id)`, `workday_visits` (último contacto y `no_sale_reason`).
- **Fórmula:** por cliente: `frecuencia_habitual_dias = mediana(diferencia entre fechas de compra consecutivas)` de los últimos 12 meses (mín. 4 compras); `dias_desde_ultima = hoy − última compra completada`; **En riesgo** si `dias_desde_ultima > 2 × frecuencia_habitual` (o > 21 días por defecto cuando hay <4 compras); **Perdido** si `> 4×`. «Compra menos»: `ventas_últimos_90d < 60 % × ventas_90d_anteriores` (con ambos > 0). `valor_en_riesgo = ventas_mensuales_promedio_12m`. Prioridad = valor_en_riesgo desc.
- **Filtros:** vendedor/ruta, estado (riesgo/perdido/menos), monto. Fijo «Al día de hoy».
- **Vista:** tabla «Visitar primero» con última compra, frecuencia habitual, lo que solía comprar (top 3 productos del cliente), último motivo de no venta; tarjeta «$X al mes en riesgo».
- **Exportación:** CSV por vendedor / PDF «lista de visitas de recuperación».
- **Riesgos:** clientes fusionados (`090_customer_merges.sql`): usar el id vigente tras la fusión; ventas de mostrador con `customer_id NULL` no cuentan; ventas anuladas/cortesías excluidas; clientes con solo un fiado impago no deben contarse como «activos»; estacionalidad semanal de la ruta (tiendas atendidas cada 14 días): por eso se usa su propia frecuencia, no un umbral fijo.

### R7 · Comparativo semana a semana y mismo día del año anterior

- **Pregunta:** «¿Esta semana voy mejor o peor que la pasada y que hace un año?»
- **Fórmula:** semana ISO de negocio (`DATE_TRUNC('week', día_negocio)`); `delta = actual − anterior`, `variación_bps = change_bps(actual, anterior)` (`range.rs` L78, devuelve `None` si el anterior es 0: mostrar «—», nunca 100 %). **Mismo día de la semana del año anterior = fecha − 364 días** (alinea lunes con lunes; `−1 año` desalinea el día de la semana) con nota si hay feriado (`commercial_calendar`). Métricas: ventas, tickets, ticket medio, utilidad, % fiado. «Semana en curso» se compara contra la misma cantidad de días transcurridos de la anterior (no semana completa).
- **Filtros:** métrica, vendedor, categoría. Reemplaza la comparación única de E1/E2.
- **Vista:** gráfico de barras 8 semanas con línea punteada del año anterior; tabla de 7 días lunes-domingo (esta semana / pasada / año anterior). Frase: «Vas 8 % abajo de la semana pasada, 3 % arriba de hace un año».
- **Exportación:** CSV; PDF no necesario (se incluye en el resumen mensual).
- **Riesgos:** el año anterior solo sirve si hay ≥ 12 meses de historia (con 3 años sí); semanas parciales; ventas del día en curso aún abiertas; devoluciones restadas por `return_date` (R-devoluciones); **mismo cálculo que E1** (misma base) para que no haya dos «ventas de la semana» distintas.

### R8 · Mezcla de pago: pagado vs fiado (y método)

- **Pregunta:** «¿Qué parte de lo que vendo me la pagan al contado, qué parte la fío, y cómo evoluciona?»
- **Fórmula:** por venta `pagado = Σ sale_payments.amount` y `fiado = total − pagado` (hallazgo 2; si `fiado < 0` ⇒ anomalía a listar, no a esconder). Mezcla = `Σ pagado por método`, `Σ fiado`, `Σ sin método (method_source='default')` sobre `Σ total` (bps). Evolución mensual y por vendedor. **Cobranza efectiva** = `Σ fiado_payments activos del período / Σ fiado otorgado del período` (cuánto de lo fiado ya se cobró). Cuidado: el efectivo recibido de ventas con vuelto: usar `sale_payments.amount`, no `cash_received`.
- **Filtros:** rango global, vendedor, cliente.
- **Vista:** barra 100 % apilada (efectivo/transferencia/tarjeta/sin método/fiado) por mes + tarjeta de «% fiado» con alerta si sube más de 3 puntos.
- **Exportación:** CSV.
- **Riesgos:** E3 hoy solo muestra lo pagado: **el total de este reporte debe cuadrar con `gross_sales` de E1** (prueba); pago mixto cuenta una vez por método (monto, no tickets); `sale_payments` con `amount>0` (no hay devoluciones de pago); ventas viejas pre-fiado: `fiado=0`; sumar abonos de fiado por `paid_at` en día de negocio.

### R9 · Devoluciones por producto, vendedor y motivo

- **Pregunta:** «¿Qué producto se devuelve más, por qué, y qué vendedor/entregador lo causa? ¿Cuánto me cuesta?»
- **Datos:** `sale_returns` (+ `sale_return_items`), `reason_code`, `deliverer_id/name`, `route_id`, `destination restock|waste`; vendedor por atribución de la venta; avisos de `seller_return_reports` pendientes como indicador aparte.
- **Fórmula:** `valor_devuelto = Σ sale_return_items.value`; `costo_perdido = Σ (quantity_milli/1000 × sale_items.unit_cost) WHERE destination='waste'`; `tasa_devolución_bps (producto) = unidades devueltas / unidades vendidas del mismo periodo` y por vendedor `valor_devuelto / ventas`; **por motivo**: reparto en bps de `reason_code` (dañado, vencido, error de pedido, tienda cerrada, otro) con traducción en español clara; «tienda cerrada» y «error de pedido» apuntan a logística, «dañado/vencido» al proveedor/almacenamiento.
- **Filtros:** rango global (por `return_date`), producto, motivo, vendedor, entregador, ruta.
- **Vista:** 3 mini-rankings (producto, motivo, vendedor), tabla de detalle, tarjeta «Perdí $X en mermas».
- **Exportación:** CSV; PDF para reclamo a proveedor (productos dañados/vencidos con lote si existiera).
- **Riesgos:** solo `status='confirmed'`; devolución parcial por línea; la tasa debe usar mismo periodo de venta (devolución puede ser de una venta de meses atrás: rotular «devoluciones del período sobre ventas del período»); IVA devuelto (`total_tax`) para el neto; no contar un informe `seller_return_reports` como devolución (solo aviso); `sale_returns` y nómina (`returns_total`) deben coincidir.

### R10 · Descuentos y cortesías otorgados por vendedor

- **Pregunta:** «¿Quién regala o rebaja más, y cuánto margen me cuesta?»
- **Fórmula:** `descuento = Σ sales.discount` (completed, no cortesía; la suma de KPI usa la misma, L376-381); `% descuento = descuento / (subtotal)` donde `subtotal` = `Σ sales.subtotal`; cortesías: `COUNT` y `Σ sales.subtotal` con `courtesy_reason IS NOT NULL`, `costo_cortesías` = Σ costo de sus líneas (L411); desglose por motivo `courtesy_reason`. Cruce: margen de las ventas con descuento vs sin descuento.
- **Filtros:** rango, vendedor (atribución), cliente, motivo.
- **Vista:** tabla vendedor × (descuento $, %, # ventas con descuento, cortesías $, costo) con alerta si el % es > 2 × promedio del equipo.
- **Exportación:** CSV.
- **Riesgos:** `sales.discount` vs `sale_items.discount`: usar solo uno por reporte y verificar que no se duplican (prueba); ventas editadas por «descuento» (`mobile_sale_edits.reason_code='discount'`) cuentan el descuento vigente; ventas anuladas fuera.

### R11 · Flujo de caja semanal y calendario de pagos

- **Pregunta:** «¿Cuánta plata entra y sale cada semana, y me alcanzará para lo que viene (proveedores, nómina)?»
- **Entradas (por día de negocio):** `Σ sale_payments.amount` de ventas completadas (por método) **+** `Σ fiado_payments.amount` activos por `paid_at`. **Salidas:** compras pagadas de contado (`supplier_purchases.payment_status='paid'`, `status='confirmed'`, por `purchased_on`), pagos de deudas a proveedores (`debt_payments` no anulados, 014), nómina pagada (`payroll_settlements.paid_on`, `total_pay`). Gastos de caja: `cash_movements` (005/006) si se usan.
- **Fórmula:** `neto_semana = entradas − salidas`; `saldo_proyectado` = neto acumulado; **próximos 30 días** = `debt_overview.balance` por `due_on` + fiados por vencer (`fiados.due_date` con saldo) + nómina sin liquidar (ya modelado en `payments_calendar/mod.rs`, que cuenta nómina, deudas y fiados). Alerta si `entradas_esperadas − salidas_comprometidas < 0` en alguna semana.
- **Filtros:** rango global, método, incluir/excluir fiado esperado.
- **Vista:** barras entradas vs salidas por semana, línea de saldo acumulado y lista «Semanas con riesgo de faltar plata».
- **Exportación:** CSV; PDF «proyección a 4 semanas».
- **Riesgos:** **no confundir venta con cobro** (por eso entradas = pagos, no `sales.total`); abonos y compras anuladas fuera; las ventas pagadas contra entrega: usar `delivery_results.collected` (068) solo como control, no sumar dos veces; devoluciones con reembolso en efectivo no existen como tabla (reconocer el límite); cuadre con caja (`workday_cash`) por jornada.

### R12 · Cumplimiento de entregas

- **Pregunta:** «¿Qué tan seguido se entrega lo vendido, cuándo falla y por qué, y cuánta venta quedó sin entregar?»
- **Fórmula:** sobre `delivery_results` (último resultado por `sale_id`, por `at` — el índice `idx_delivery_results_sale (sale_id, at DESC)` lo permite): `entregadas = status='delivered'`, `% cumplimiento = entregadas / (entregadas + no entregadas)` en bps; **parciales** (`partial=true`, 091) con `partial_items` (`ordered_milli` vs `delivered_milli`) ⇒ `% unidades entregadas`; motivos de no entrega (`reason`: cerrado, ausente, rechazado, sin stock, otro); `valor_sin_entregar = Σ sales.total` de ventas «not_delivered»; `cobrado_en_entrega = Σ collected` vs `Σ sale_payments` de esas ventas (control de efectivo del entregador); por entregador (`worker_name`) y por ruta.
- **Filtros:** rango global, entregador, ruta, motivo.
- **Vista:** tarjetas (cumplimiento %, parciales, sin entregar $), ranking de entregadores, barra de motivos; «Sin stock» se enlaza con R2.
- **Exportación:** CSV.
- **Riesgos:** una venta con varios resultados (reintentos): contar el último, no todos; entrega parcial «solo se REGISTRA: no toca ventas, stock, fiados ni caja» (comentario de `091`): no ajustar montos de venta con ello; resultados de ventas anuladas después: excluir; `collected` puede ser NULL.

---

## 4. ¿Cuáles se pueden construir sobre `sales_daily_summary` (PERF-04, migración 094) y cuáles no?

**Supuesto honesto:** la migración 094 **no está en el árbol** (hallazgo 11). Según BACKLOG §29/PERF-04 será una tabla «de ventas, ítems, categoría y producto por día, mantenida por triggers, reconstruible desde las ventas». No conozco sus columnas. Lo que sigue depende de que incluya (o se le pida incluir) estas **dimensiones y medidas**; pedirlas ahora al agente de PERF-04 es mucho más barato que una segunda tabla:

**Granularidad mínima recomendada para que sirva a estos reportes** (día de negocio en la zona horaria de `app_settings`):
- Tabla «venta/día»: `day, worker_id (nullable → mostrador), customer_id (nullable)`, medidas: `tickets, gross_total, tax_total, discount_total, subtotal, courtesy_count, courtesy_value, cogs_known (solo ventas fully_costed), net_costed (Σ total−tax de ventas fully_costed), uncosted_tickets, paid_total, credit_total (= total − pagado), paid_cash/card/transfer/default`.
- Tabla «producto/día»: `day, variant_id, worker_id (nullable)`, medidas: `qty_milli, gross_alloc, tax_alloc, cost_known, costed_revenue, uncosted_milli`, ya con el prorrateo `ALLOCATED_ITEMS_CTES` aplicado al escribir.
- Tabla «devolución/día»: `day (return_date), variant_id, worker_id, reason_code, destination`, medidas `value, tax, qty_milli, cost_lost`.
- Triggers a mantener: INSERT/UPDATE de `sales` (estado, anulación, edición), de `sale_items` (edición), `sale_payments`, `sale_returns` (confirmar/anular), `imported_workday_sales` (aparece la atribución **después** de insertar la venta: el trigger de la venta solo no basta).

| Reporte | ¿Sobre el resumen? | Qué necesita aparte |
|---|---|---|
| R1 Fiados envejecidos | **No** (consulta propia) | Es una foto con saldos vivos por fiado. 156 mil ventas no intervienen: `fiados` es pequeña (miles). Solo el cruce «ventas mensuales de la tienda» sale del resumen venta/día por `customer_id` |
| R2 Qué comprar | **Parcial** | Ventas por variante últimos 28/56 días: sí, del resumen producto/día. Stock, proveedor, lead time, pedidos pendientes: consulta propia (tablas pequeñas) |
| R3 Vendedor/ruta/día | **Sí** (ventas, tickets, descuentos, fiado, utilidad, devoluciones por `worker_id`) | Visitas (`workday_visits`), descuadres (`workday_cash`): consulta propia, tablas pequeñas |
| R4 Capital inmovilizado | **Parcial** | «Última venta por variante»: `MAX(day)` del resumen producto/día (o tabla pequeña `variant_last_sale`); stock/costo: consulta propia |
| R5 Rentabilidad ABC | **Sí** (producto/día con costo prorrateado) | Costo actual de variante: join a `product_variants` |
| R6 Clientes perdidos | **Parcial** | Compras por cliente por día: venta/día con `customer_id` (156 mil ventas ⇒ ~miles de clientes × días). Si el resumen no trae `customer_id`: consulta propia con índice (§5) |
| R7 Semana a semana / año anterior | **Sí** | Nada; es agregar por semana ISO del resumen venta/día |
| R8 Mezcla pagado/fiado | **Sí** (si lleva `paid_*` y `credit_total`) | Cobranza efectiva: `fiado_payments` (consulta propia, tabla pequeña) |
| R9 Devoluciones | **Sí** (resumen de devoluciones/día) | Tasa por producto: unidades vendidas del resumen producto/día |
| R10 Descuentos | **Sí** | Motivos de cortesía: consulta propia sobre `sales` filtrada por rango (índice de fecha) |
| R11 Flujo de caja | **Parcial** | Entradas por día: resumen `paid_*`; abonos de fiado, compras, deudas, nómina: consulta propia (tablas pequeñas) |
| R12 Entregas | **No** | `delivery_results` es pequeña (una fila por venta de ruta): consulta propia con índice en `at` |

Resultado: **6 sobre el resumen** (R3 núcleo, R5, R7, R8, R9, R10), **4 mixtos** (R2, R4, R6, R11), **2 de consulta propia** (R1, R12).

**Qué debe garantizar el resumen (condición para confiar):**
1. Reconstruible: función `rebuild_sales_daily_summary(desde, hasta)` que vuelve a calcular desde `sales/sale_items/...`.
2. **Igualdad al centavo** contra el cálculo directo sobre todo el historial (misma prueba que exige PERF-04), por cada medida que usen estos reportes.
3. Los triggers deben cubrir las 4 cosas que cambian una venta después de creada: anulación (`voided_at`), edición móvil aplicada, devolución confirmada/anulada, y atribución a vendedor llegada después.
4. Una columna `source_version` o marca de reconstrucción para poder detectar «resumen desactualizado» y caer a la consulta directa sin romper la pantalla.

---

## 5. Rendimiento: presupuesto < 500 ms con 3 años (≈156 mil ventas, ≈550 mil líneas)

Medido por T5 (BACKLOG §29): hoy categorías 1.928 ms a 2 años, productos 1.317 ms, KPIs 548 ms. Los índices existentes ya sirven al rango por fecha (`idx_sales_created_at`, 006 L49). **Ningún reporte nuevo debe leer `sale_items` completo para rangos >90 días; debe usar el resumen o una consulta acotada.**

Índices existentes aprovechables: `idx_sales_created_at`, `idx_sales_status`, `idx_sales_customer (customer_id)` (024), `idx_sales_delivery_date/route` (061), `idx_sale_items_sale/variant` (006), `idx_sale_payments_sale`, `idx_movements_variant/date/sale` (003), `idx_fiados_customer/worker/due`, `idx_fiado_payments_fiado` (072), `idx_delivery_results_sale` (068), `idx_sale_returns_sale/date/route` (063), `idx_workday_visits_worker (worker_id, arrived_at)` (041), `idx_workday_cash_day` (084), `idx_payroll_settlements_period`, `idx_supplier_purchase_items_variant` (062). **`idx_iws_sale` (089) aún no está en el árbol** y la atribución de vendedor depende de él (PERF-08).

| Reporte | Costo sin resumen | Camino para < 500 ms | Índice / objeto nuevo propuesto |
|---|---|---|---|
| R1 Fiados | filas de `fiados` activas (miles) + abonos; trivial | consulta directa; agregación en una pasada con `LEFT JOIN LATERAL` (L175) | `fiado_payments (fiado_id) WHERE status='active'` parcial; `fiados (status, credit_date)` |
| R2 Qué comprar | ventas por variante 28-56 días (~15-25 mil líneas) | resumen producto/día; si no, ventana de 56 días con `idx_sales_created_at`; lead time: última 5 compras por proveedor (`idx_supplier_purchases_supplier`) | `inventory_movements (variant_id, movement_type, created_at DESC)` parcial para `purchase`; tabla `variant_daily` si 094 no la trae |
| R3 Vendedor | `DISTINCT` sobre `imported_workday_sales` + join `sales` | resumen venta/día con `worker_id`; sin él, se necesita mapa persistente `sale_worker(sale_id PK, worker_id)` mantenido al importar | `idx_iws_sale` (089); o `sale_worker (worker_id, sale_id)` |
| R4 Inmovilizado | `NOT EXISTS`/`MAX` correlacionado por variante sobre `sale_items` (L803-811, L836-844 hoy) | tabla chica `variant_last_sale(variant_id PK, last_sold_on)` mantenida por trigger (≤ 5 mil filas) | `variant_last_sale` o `MAX(day)` del resumen; `sale_items (variant_id, sale_id)` cubriente como respaldo |
| R5 Rentabilidad | asignación por ventana sobre todas las líneas: lo que hoy tarda 1-2 s | **sí o sí** resumen producto/día; el reporte lee cientos/miles de filas | el del resumen: `(day, variant_id)` |
| R6 Clientes perdidos | ventas por cliente 12-15 meses (~50 mil ventas) | resumen venta/día por `customer_id`, o consulta con índice cubriente | `sales (customer_id, created_at) INCLUDE (total) WHERE status='completed' AND courtesy_reason IS NULL` |
| R7 Semana a semana | 2 rangos de 8-12 semanas | resumen venta/día; lecturas de ≤ 400 filas | `(day)` del resumen |
| R8 Mezcla | `sale_payments` del rango | resumen venta/día (`paid_*`, `credit_total`) | del resumen; abonos: `fiado_payments (paid_at)` |
| R9 Devoluciones | `sale_returns` es chica (~1-3 % de ventas) | consulta directa con `idx_sale_returns_date`; tasa vs unidades vendidas del resumen | `sale_return_items (variant_id)`; `sale_returns (return_date, status)` |
| R10 Descuentos | `sales` del rango (≤ 732 días) | resumen venta/día (`discount_total`) | del resumen |
| R11 Flujo de caja | 4 fuentes pequeñas + pagos | resumen para entradas; el resto directas | `supplier_purchases (purchased_on)` `WHERE status='confirmed'`; `payroll_settlements (paid_on)`; `fiado_payments (paid_at)` |
| R12 Entregas | una fila por entrega | consulta con «último resultado por venta» vía `DISTINCT ON (sale_id) ORDER BY sale_id, at DESC` | `delivery_results (at DESC, sale_id)`; `(worker_id, at)` |

Reglas de rendimiento transversales:
- **Un solo plan por reporte, sin CTE materializada ni ventana sobre todas las líneas** (la causa de PERF-01/02; BACKLOG §29). Para el rango > 92 días usar el resumen; para ≤ 92 días puede usarse la tabla base.
- **Paginar y limitar** (el validador ya limita a 1..100, `range.rs` L31); exportar CSV recorre por lotes, no carga todo (tope 20 MB, `handlers.rs` L398).
- **Caché de pestaña** por (reporte, filtros, `importTick`) en el frontend; ya existe `useImportTick` (`Reports.tsx` L58) que invalida al llegar datos nuevos.
- **Medir con datos reales:** reutilizar el generador de 157 mil ventas del informe T5 (PERF-07 pide repetirlo en el PC del cliente). Cada reporte entra con una prueba de tiempo `< 500 ms` en 3 años y una prueba `EXPLAIN` sin `Seq Scan` sobre `sale_items`.
- **`work_mem` por consulta** (`SET LOCAL`, PERF-05) solo como paliativo mientras llega 094.

---

## 6. Plan de implementación

Tallas: **S** ≈ ½-1 día, **M** ≈ 2-3 días, **L** ≈ 4-6 días (por una persona, incluidas pruebas). «Pruebas de igualdad» = recalcular con SQL directo y comparar **al centavo** (`assert_eq!` sobre enteros) contra el reporte.

Estructura común (hacer **una vez**, talla M, antes del primer reporte):
- Módulo `reports/valor/` con un archivo por reporte (consulta + DTO), registrar comandos en `reports/router.rs` y en `lib.rs`.
- DTOs en `reports/dto.rs`; en TS: `src/types/reports.ts` y `src/services/reports.service.ts`.
- Un `ReportFilter` extendido (opcionales `worker_id`, `route_id`, `customer_id`, `supplier_id`, `as_of`) reutilizando `filter.validate()` (`range.rs` L27-33).
- Utilidad común de **día de negocio y rango** (el patrón `$1::DATE::TIMESTAMP AT TIME ZONE $3`, L8-9) y de **atribución a vendedor** (extraer de `payroll/service.rs` L609-640 a una función compartida, para que nómina y reportes den lo mismo).
- Componente `ReportTable` con exportación CSV (extender `ReportCsvButton.tsx`) y un `exportPdf` (impresión nativa de la ventana Tauri o plantilla simple; **decidir una vez**).

| # | Reporte | Backend Rust | Pantalla TS | Pruebas de igualdad al centavo | Dependencias |
|---|---|---|---|---|---|
| R1 | Fiados envejecidos | **M** (consulta + cubetas + riesgo; reutiliza ROW_SQL) | **M** (tarjetas, tabla expandible, PDF cobro) | Σ saldos por cubeta = Σ saldo de pantalla Fiados; Σ por tienda = Σ total; abonos anulados no suman | ninguna |
| R2 | Qué comprar | **L** (venta diaria neta, lead time, en camino, empaque) | **M** (agrupado por proveedor, crear lista) | cantidades vendidas = Σ `quantity_milli` directo; devoluciones `restock` restadas; `costo_estimado` = Σ cant×cost | `081` proveedor↔producto; resumen o ventana de 56 días |
| R3 | Vendedor / ruta / día | **L** (6 fuentes: ventas, devoluciones, fiado, descuentos, visitas, caja) | **L** (tabla comparativa + heatmap + hoja PDF) | Σ por vendedor + mostrador = KPI de ventas del rango; = `payroll_settlements.sales_total/returns_total` | extraer atribución compartida; `idx_iws_sale` |
| R4 | Capital inmovilizado | **M** (`variant_last_sale` + escalones) | **M** | Σ valor = Σ directo `ROUND(stock_milli×cost/1000)` de las mismas variantes; coincide con E8/E9 | tabla/trigger `variant_last_sale` o 094 |
| R5 | Rentabilidad ABC | **M** (sobre resumen producto/día; ABC y deriva de costo) | **M** | Σ ingreso, Σ costo, Σ utilidad = KPIs (E1) cuando todo está costeado; igual a `fetch_top_products` fila a fila | 094 (o PERF-01/02 resueltos) |
| R6 | Clientes que dejaron de comprar | **M** (mediana de intervalos, estados) | **S-M** | n.º de compras y monto de últimos 90 d = directo de `sales`; clientes fusionados | 090; índice por cliente |
| R7 | Semana a semana / año anterior | **S-M** (semana ISO, −364 días) | **M** (gráfico con línea del año anterior) | semana = Σ días del KPI (E1/E2); semana ISO frontera de mes; huso | resumen venta/día |
| R8 | Mezcla pagado/fiado | **S-M** | **S** | `pagado + fiado = total` por venta (cero anomalías) y = `gross_sales` E1 | resumen con `paid_*` |
| R9 | Devoluciones | **M** | **M** | Σ por motivo = Σ por producto = Σ por vendedor = `payroll` `returns_total` | `sale_returns` |
| R10 | Descuentos/cortesías | **S** | **S** | Σ descuento = `discount_total` de E1; cortesías = `courtesy_value/cost` | — |
| R11 | Flujo de caja | **L** (5 fuentes + proyección) | **M** | entradas = Σ `sale_payments` + `fiado_payments` directo; salidas = Σ compras+deudas+nómina | 084; `payments_calendar` |
| R12 | Entregas | **M** | **S-M** | n.º entregadas + no entregadas = n.º de ventas con resultado; parciales según `partial_items` | 068/091 |

**Orden recomendado (los 4 mejores primero, por decisión del dueño):**
1. **R1 Fiados envejecidos** — decide a quién cobrar; no depende del resumen; valor inmediato y máxima urgencia de caja. (backend M + TS M)
2. **R4 Capital inmovilizado** — decide qué no se mueve; corrige el límite principal de E8; tabla `variant_last_sale` pequeña. (M + M)
3. **R3 Vendedor/ruta** — decide quién rinde; primero la extracción de atribución compartida (S) y la versión con ventas/devoluciones/fiado/descuento; visitas y caja después. (L + L, entregar por fases)
4. **R2 Qué comprar** — decide qué comprar; empezar con ventana de 28 días y proveedor, añadir lead time después. (L + M)
5. R5 Rentabilidad ABC (cuando 094 esté fusionado)
6. R8 Mezcla pagado/fiado y R10 Descuentos (S, rápidos, reutilizan la base de R3)
7. R6 Clientes perdidos
8. R7 Semana a semana y año anterior
9. R9 Devoluciones
10. R11 Flujo de caja
11. R12 Entregas

Fases: **F0** (estructura común + atribución compartida + filtro global, §7) → **F1** R1, R4 → **F2** R3 (núcleo), R2 → **F3** (tras PERF-04) R5, R8, R10, R7 → **F4** R6, R9, R11, R12.

**Pruebas obligatorias en cada reporte** (patrón de `repository.rs` L1267-1347 con semilla fija):
- Datos sintéticos con ventas completadas/anuladas/reembolsadas/cortesía, con IVA 0/5/19 %, descuento, líneas sin costo, devoluciones restock y waste, ventas editadas, fraccionadas, fiado parcial, en 2 jornadas, en límite de medianoche (zona horaria) y de mes.
- Prueba de igualdad: reporte vs cálculo directo independiente (SQL plano + suma en Rust con `i128`) con `assert_eq!` exacto.
- Prueba de tiempo con 157 mil ventas: `< 500 ms`.
- Prueba de «resumen = base» en R3/R5/R7/R8/R9/R10 cuando existan los triggers de 094, incluida la reconstrucción.
- Pruebas de pantalla (vitest, patrón `ReportCsvButton.test.tsx`): estados vacío/error/cargando, rótulos «con IVA», exportación.

---

## 7. Mejoras de UX del panel

Hoy: filtro único arriba (`Reports.tsx` L102-153), un CSV por pestaña, «Trabajadores» ignora el filtro, y varias vistas son «foto de hoy» pero se ven afectadas por el rango (confunde).

1. **Filtro global visible y obedecido por todo.** Un solo control «Período» (presets de L37-44 + «Esta semana», «Semana pasada», «Mes pasado», «Hoy», «Ayer»), siempre a la vista (barra fija). Las vistas «al día de hoy» (R1, R4, R6, inventario) muestran una etiqueta fija «Foto de hoy (no depende del período)» para que nadie piense que el filtro las afecta. Corregir E14 para que respete el período. Recordar la última selección entre pestañas y al reabrir. Avisar claramente del tope de 732 días (`range.rs` L7) con mensaje en lenguaje simple («Elige hasta 2 años»).
2. **Comparar períodos explícito.** Selector «Comparar con: período anterior · mismo período del año pasado · ninguno» (hoy es una casilla que cambia sola según el preset, L71-81 y L83-91: confuso). Siempre mostrar el rango comparado en texto («1-7 dic vs 24-30 nov»). Variación con signo y color **y** texto («subió 8 %»), nunca solo color (accesibilidad). Si el período previo es 0, mostrar «Sin datos antes» y no «100 %» (ya lo hace `change_bps`).
3. **«Qué hacer con esto» en cada tarjeta.** Cada tarjeta lleva debajo una frase con acción y botón:
   - Fiados 60+ → «3 tiendas deben más de 60 días. [Ver lista de cobro]».
   - Capital dormido → «$2,1 M parados hace 90+ días. [Ver qué liquidar]».
   - Stock por agotarse → «12 productos se acaban antes de que llegue el pedido. [Crear lista de compra]».
   - Vendedor con tasa de devolución alta → «Pedro devuelve 3× el promedio. [Ver sus devoluciones]».
   Regla: la acción es un enlace a la pestaña/filtro correspondiente (no texto muerto) y las frases salen de plantillas con el dato (reproducibles y auditables; **no** depender de la IA de E15 para esto).
4. **Lenguaje simple.** Sin jerga: «bps» nunca visible (siempre %); «COGS» → «Costo de lo vendido»; «Rotación 4,2×» acompañada de «el inventario dura ~87 días»; «Ticket medio» con tooltip «Lo que gasta en promedio cada compra»; «Utilidad bruta» → «Ganancia antes de gastos»; estados `overdue` → «Vencido». Cada reporte tiene una línea «¿Para qué sirve?» y otra «¿Cómo se calcula?» (enlace a la fórmula resumida de este documento, con la regla de IVA y devoluciones visible: «Ventas con IVA, sin devoluciones»).
5. **Inicio útil:** una pestaña «Hoy / Qué atender» con las 4 tarjetas de decisión (cobrar, comprar, vendedores, parado) arriba y los demás reportes agrupados por pregunta: **Vender · Cobrar · Comprar · Equipo · Dinero** (en lugar de por tabla técnica: Resumen / Productos / Inventario / Obligaciones / Trabajadores). Mantener atajos a las pestañas actuales.
6. **Tablas:** ordenar por cualquier columna, buscar, fila expandible, fijar encabezado, mostrar siempre el total al pie y la nota «N líneas sin costo / N ventas sin vendedor» (la integridad de cifras a la vista). Texto en `rem`. Todo botón con feedback (`ActionButton`/`useAction`, regla del preámbulo): exportar CSV/PDF, «Crear lista de compra», «Copiar mensaje de cobro».
7. **Exportación:** mismo botón en cada reporte con menú «CSV / PDF»; el nombre del archivo incluye reporte y período (`fiados-envejecidos-2026-12-23.csv`); el CSV usa `;` y decimales con coma si así lo hace `utils/csv` (verificar). El PDF replica filtros y fecha/hora de generación y la leyenda de IVA/devoluciones.
8. **Cargando / vacío / error:** esqueleto por tarjeta (ya existe `Skeleton`), mensajes de vacío con la causa («No hay fiados vencidos: ¡buen trabajo!») y error con reintento; no bloquear la pantalla entera si un reporte falla (hoy `DashboardTab` muestra un error general, L277).
9. **Rendimiento percibido:** cargar primero las tarjetas, luego tablas pesadas; mostrar «Calculado hace 2 min» con botón «Actualizar» y cache por `importTick`.

---

## 8. Decisiones por defecto tomadas y preguntas abiertas para el dueño

Por defecto (editables en ajustes de reportes): cubetas de fiado 0-7/8-30/31-60/60+ por fecha del fiado; ventana de reposición 28 días y objetivo 14 días de cobertura; inmovilizado desde 61 días; ABC 80/95; cliente «en riesgo» a 2× su frecuencia y «perdido» a 4×; devoluciones restadas por fecha de la devolución; año anterior = −364 días.

Preguntas abiertas:
1. ¿Las ventas hechas en el PC (sin celular) son relevantes para vendedor? Hoy no tienen vendedor (`sales.created_by` es el usuario del PC); se muestran como «Mostrador».
2. ¿Se quiere que **los reportes de ventas descuenten devoluciones** (cambia cifras de E1-E7 respecto a hoy)? Recomendado, pero cambia números ya vistos: decidir y avisar.
3. ¿Hay plazo de pago pactado por tienda (para `due_date` por defecto del fiado)? Hoy `due_date` es opcional.
4. Lo que **no pude verificar** (solo lectura, sin ejecutar): columnas finales de 094; si `sales.discount` coincide con `Σ sale_items.discount` en todas las ventas importadas; si ventas de PC siempre tienen `sale_payments` que suman el total; los tiempos reales de cada consulta nueva (las cifras de §5 vienen del informe T5, no de mi medición).

---

## 9. Resumen ejecutivo

- Reportes de hoy: 5 pestañas (Resumen, Productos, Inventario, Obligaciones = deudas a proveedores, Trabajadores) y ~15 vistas; **sin cuentas por cobrar, sin devoluciones restadas, sin vendedor/ruta real, sin PDF**; 3 años no caben en un rango (tope 732 días).
- Dato crítico: `sales` no tiene vendedor (se deduce por `imported_workday_sales`) y el fiado no tiene llave a la venta (`pagado = Σ sale_payments`, `fiado = total − pagado`).
- 12 reportes nuevos; los 4 primeros: **R1 fiados envejecidos, R4 capital inmovilizado, R3 rendimiento por vendedor, R2 qué comprar**.
- Sobre el resumen PERF-04: 6 completos, 4 mixtos, 2 propios; pedir ya al agente de 094 las dimensiones `worker_id`, `customer_id`, `paid_*/credit_total` y devoluciones/día.
- Todo con las reglas de dinero de §2 y prueba de igualdad al centavo; presupuesto < 500 ms con índices de §5.
