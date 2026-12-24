# Auditoría de escala — pantallas y consultas (2026-12-24)

**Objetivo:** que el negocio del cliente (3 años, 157 000 ventas, 3 000 productos, 3 000 tiendas/clientes) abra cada
pantalla y responda al escribir en **menos de 300 ms** en uso normal.

## Cómo se midió

Prueba a mano `src-tauri/tests/scale_audit.rs` (`#[ignore]`: no corre en la suite normal):

```
node scripts/probar-bd.mjs --test scale_audit -- --ignored --nocapture
```

Base PostgreSQL temporal, sembrada con: 157 000 ventas (2 renglones y 1 pago c/u, 1 % anuladas, 60 % con cliente),
3 000 productos/variantes, 3 000 clientes, ~314 000 + 60 000 movimientos de inventario, 3 925 devoluciones,
40 000 fiados (13 000 con abono), 300 000 eventos de auditoría, 5 000 compras (30 000 renglones), 100 proveedores,
1 000 cierres de caja. Se llama a **la misma función que usa el comando de cada pantalla** (sin la capa de Tauri).
Cada consulta se mide dos veces: **1.ª** (fría) y **2.ª** (la de uso diario, caché caliente). Máquina: este PC de
trabajo (una sola tarea pesada a la vez). Las cifras de «1.ª» de algunos reportes incluyen el recálculo único del
resumen diario tras la siembra masiva (ver notas).

## Resultado (2.ª lectura, ms) — todo lo medido

| Pantalla | Consulta | 1.ª | 2.ª |
|---|---|---:|---:|
| Ventas | abrir (página 1) | 146 | 28 |
| Ventas | página 50 | 28 | 28 |
| Ventas | rango de 30 días | 6 | 14 |
| Ventas | por cliente | 0 | 4 |
| Ventas | por método (tarjeta) | 150 | 129 |
| Ventas | buscar por número | 1 | 0 |
| Ventas | marca «con devolución» | **595** | **635** → **69 / 62** (arreglado, ver abajo) |
| Ventas | detalle de una venta | 16 | 1 |
| Inventario | abrir (productos) | 8 | 3 |
| Inventario | buscar «Producto 12» | 11 | 9 |
| Inventario | buscar por código | 4 | 4 |
| Inventario | filtro por categoría / stock bajo | 0 | 0–1 |
| Inventario | buscar variantes (venta/compra, al escribir) | 3 | 3 |
| Inventario | escanear código de barras | 0 | 0 |
| Inventario | kardex de una variante | 9 | 5 |
| Inventario | kardex general (página 1) | 140 | 41 |
| Inventario | kardex con fechas | 13 | 13 |
| Inventario | alertas de stock bajo / valor del inventario | 1–3 | 0–2 |
| Inventario | exportar inventario a CSV (leer filas) | 17 | 19 |
| Clientes | abrir | 68 | 65 |
| Clientes | buscar «Tienda 12» | 8 | 7 |
| Clientes | ficha | 0 | 0 |
| Fiados | abrir (todos) | 144 | 142 |
| Fiados | solo vencidos | 148 | 146 |
| Fiados | buscar tienda | 26 | 26 |
| Fiados | totales | 79 | 80 |
| Deudas | abrir / resumen | 8 / 2 | 6 / 0 |
| Devoluciones | abrir | 22 | 22 |
| Auditoría | abrir | 42 | 34 |
| Auditoría | filtro por módulo | 12 | 11 |
| Auditoría | buscar texto | 176 | 176 |
| Panel (30 días) | KPIs / serie / mapa de calor / top productos / categoría / métodos | 55 / 36 / 8 / 59 / 61 / 21 | 43 / 35 / 5 / 58 / 61 / 20 |
| Panel (30 días) | top clientes / nuevos vs. fieles / sin movimiento / rotación / alertas | 5 / 6 / 2 / 36 / 5 | 5 / 4 / 1 / 39 / 4 |
| Panel (2 años, máximo permitido) | KPIs / serie | (recálculo único) / 2 | 3 / 1 |
| Panel (2 años) | mapa de calor / top productos / categoría / métodos | 128 / 103 / 159 / 127 | 124 / 100 / 166 / 138 |
| Panel (2 años) | top clientes / nuevos vs. fieles / rotación | 68 / 58 / 89 | 65 / 58 / 88 |
| Panel | valorización / cuentas por pagar / antigüedad / vencimientos | 7 / 3 / 0 / 0 | 7 / 10 / 0 / 0 |
| Reportes | cuentas por cobrar (antigüedad) | 262 | 245 |
| Reportes | capital dormido | (recálculo único) | 79 |
| Reportes | qué comprar | 46 | 44 |
| Reportes | rentabilidad / mezcla de pago / devoluciones / descuentos / vendedores (3 años) | ver `seller_performance_integration` (≤ 100 ms) | |
| Proveedores | abrir / ficha | 12 / 0 | 3 / 3 |
| Compras | historial / de un proveedor / buscar al escribir / catálogo / reponer / faltantes / por pagar | 15 / 3 / 4 / 5 / 2 / 6 / 2 | 9 / 1 / 5 / 2 / 2 / 2 / 3 |
| Equipo | trabajadores / tiendas de ruta (3 000) / tablero (30 d) / ventas por trabajador (12 m) | 1 / 17 / 2 / 67 | 1 / 19 / 1 / 67 |
| Nómina | vista previa semanal / liquidaciones | 220 / 2 | 213 / 0 |
| Importación | ventas pendientes / caja de jornadas / archivo de inventario para el celular | 1–2 / 0–2 / 35 | 2 / 2 / 46 |
| Importación | **jornada de 1 000 ventas** (3 renglones c/u) sobre la base de 157 000 | **8 091** | — |
| Importación | la misma jornada en base **vacía** | **6 956** | — |
| Importación | el mismo archivo otra vez (idempotente) | 141 | — |
| Respaldo | estado del respaldo (lo que consulta la pantalla) | 5 | 3 |

## Hallazgos

### Arreglado (rama propia, verde)

1. **Ventas → filtro «con devolución / editada / arrepentimiento»: 600 ms → ~60 ms.** El filtro usaba un `CASE`
   sobre el parámetro y el planificador revisaba las 157 000 ventas con `EXISTS`; ahora se arma según la etiqueta con
   `id IN (subconsulta)` (hash). Mismo conjunto de ventas y mismos totales; sin migración. Rama
   `perf/pc-ventas-marca-devolucion` (prueba de igualdad contra la consulta original para las tres etiquetas,
   incluida una devolución de dinero confirmada).

Es lo único que pasaba de 300 ms en uso normal.

### Entre 100 y 300 ms (no hace falta tocar; se deja con su costo)

| Pantalla | ms | Por qué | Qué costaría bajarlo |
|---|---:|---|---|
| Cuentas por cobrar (antigüedad) | ~250 | recorre los 40 000 fiados abiertos con sus abonos | resumen por fiado: migración + invalidación; riesgo en cifras de dinero. Con ~3 000 tiendas reales (no 40 000 fiados) queda ~50 ms |
| Nómina: vista previa | ~215 | arma ventas/devoluciones por trabajador del período | resumen por vendedor ya existe (096); se podría leer de ahí |
| Fiados: abrir / totales | ~145 / ~80 | tope de filas ya aplicado (`MAX_ROWS`); suma abonos de todos | igual que cuentas por cobrar |
| Ventas filtradas por método de pago | ~130 | cuenta y suma 1/3 de las ventas (dos recorridos) | juntar conteo+suma en una consulta (−40 %); sin urgencia |
| Auditoría: buscar texto | ~176 | `ILIKE` sobre 300 000 resúmenes | índice `pg_trgm` = extensión nueva; se deja |
| Panel en 2 años (máximo) | 60–166 | agrega 157 000 ventas sin resumen para esos cortes | ya hay resumen diario (094–096) para lo demás |
| Kardex general (1.ª) | 140 | primera lectura del índice; 41 ms después | — |

### No es un problema de escala (documentado)

- **Importar una jornada de 1 000 ventas tarda ~7–8 s, pero el costo es el mismo con la base vacía (7 s).** No crece
  con el tamaño del negocio: son ~7 ms por venta (cada venta es su propia transacción con bloqueo de existencias,
  asientos de pago, movimientos y auditoría, para que el dinero y el stock cuadren). Una jornada normal (30–60 ventas)
  tarda 0,2–0,4 s; la importación corre en segundo plano después de la sincronización. Volver más rápido exigiría
  agrupar ventas en una sola transacción, tocando el camino del dinero: **no se hizo**. Reimportar el mismo archivo
  cuesta 141 ms (idempotente, no duplica).
- **«1.ª» de KPIs 2 años (8 s) y capital dormido (3,9 s)** son el recálculo ÚNICO del resumen diario tras insertar
  157 000 ventas de golpe (PERF-04). En producción los días se recalculan al cerrar/importar, y la 2.ª lectura ya es
  de 3 ms / 79 ms. Tras migrar una base grande por primera vez ocurre una vez.

### Pantallas no medidas y por qué

- *Buscador global* y *Por hacer*: no hay comando propio; el Por hacer se arma en el frontend con los comandos de
  esta tabla (conteos de pendientes, fiados, respaldo, faltantes), todos < 100 ms.
- *Caja/cierre*: el PC no tiene módulo de caja propio (la caja de las jornadas es `list_workday_cash`, 2 ms).
- *Arranque de la app*: lo dominan las migraciones y `probe_health`; no depende del tamaño de las tablas medidas aquí
  (ver `tests/migration_upgrade.rs` para las migraciones).
- *Respaldo (duración)*: depende del tamaño en disco; ya tiene tiempos escalados (P3) y espacio previo (P2).

## Reglas respetadas

Sin cifras de dinero cambiadas, sin formato nuevo, sin dependencias, sin migraciones (no se necesitó 099).
