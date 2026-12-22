# Rendimiento con un año de datos

Medido el 2026-12-14 en la rama `recuperacion-ayer-v1`, con PostgreSQL 18 local
y la compilación de pruebas (las dependencias van optimizadas). No se midió la
pantalla: son los tiempos del servidor de la app, sin dibujar.

## Escenario

- 3 vendedores, 30 tiendas por día y 10 líneas por venta, durante 300 días.
- 900 jornadas cargadas por el camino real de importación: **27.000 ventas y
  270.000 líneas**, 500 productos, base de 140 MB.
- Una de cada diez jornadas trae una venta con un producto que no existe
  (90 en «Ventas por resolver»).

Se repite con (crea una base `cf_perf_*` y la borra al acabar):

```text
cd src-tauri
DATABASE_URL=postgres://postgres@localhost:5432/postgres CF_PERF_BACKUP=1 \
  cargo test --test performance -- --ignored --nocapture
```

## Resultado

Primera medición, antes de tocar nada. Ninguna operación era claramente lenta;
después se redujo el panel de Trabajadores (ver «Mejoras»). «Vacía» son 3 jornadas; «llena», el año completo. Cada
cifra es la mediana de 1 a 5 repeticiones.

### Importación y ventas por resolver

| Operación | Vacía | Llena |
| --- | ---: | ---: |
| Importar una jornada (30 ventas) | 280–350 ms | 310–520 ms |
| Volver a cargar un archivo ya recibido | 11 ms | 10 ms |
| Mismo día cerrado otra vez (30 repetidas) | 110 ms | 360–560 ms |
| Lista de ventas por resolver (90) | — | 224 ms |
| Reintentar / descartar | — | 34 / 3–17 ms |

La carga del año completo tardó entre 303 y 327 s (0,34–0,36 s por jornada de
media). Las cifras con dos valores son de dos ejecuciones completas.

### Ventas, inventario, trabajadores y auditoría

| Operación | Vacía | Llena |
| --- | ---: | ---: |
| Ventas: primera página / página 500 | 1 / 1 ms | 6 / 8 ms |
| Ventas: por mes, cliente o número | 1 ms | 1–2 ms |
| Ventas: por método de pago | 1 ms | 30 ms |
| Inventario: lista, buscar, existencias bajas | 1 ms | 1–2 ms |
| Kardex: primera página / último mes | 2 / 7 ms | 40 / 58 ms |
| Inventario: foto para el celular | 11 ms | 12 ms |
| Trabajadores: panel de 60 días | 14 ms | 468 ms |
| Trabajadores: datos que viajan a la pantalla | 145 KB | 11,5 MB |
| Trabajadores: tiendas de ruta | 3 ms | 22 ms |
| Auditoría: primera página / buscar texto | 7 / 1 ms | 8 / 60 ms |

### Reportes (base llena)

| Reporte | 30 días | Un año |
| --- | ---: | ---: |
| Indicadores | 73 ms | 221 ms |
| Serie de ventas | 31 ms | 161 ms |
| Productos más vendidos | 112 ms | 917 ms |
| Por categoría | 127 ms | 1208 ms |
| Rotación | 45 ms | 101 ms |
| Alertas de existencias | 28 ms | 100 ms |
| Métodos de pago, calor, clientes, inventario | 2–8 ms | 2–26 ms |
| Ventas por vendedor (12 meses) | — | 58 ms |

Con la base vacía todos tardan menos de 40 ms.

### Respaldo

| Operación | Tiempo | Tamaño |
| --- | ---: | ---: |
| Respaldo (sin cifrar) | 2,6 s | 11,9 MB |
| Restauración (con su respaldo previo) | 12–14 s | — |

## Lo más lento y por qué

`EXPLAIN (ANALYZE, BUFFERS)` de «Por categoría» a un año (1,2–1,4 s):

| Paso | Tiempo aproximado |
| --- | ---: |
| Sumar las líneas por venta (27.000 grupos, usa disco) | 330 ms |
| Ordenar 270.000 líneas por venta (externo, 15 MB en disco) | 120 ms |
| Repartir descuento e IVA (dos ventanas en `NUMERIC`) | 480 ms |
| Sumar por categoría | 150 ms |

«Productos más vendidos» hace el mismo reparto. Subir `work_mem` a 32 o 64 MB
solo baja un 10 % y quitar el JIT no cambia nada. Un índice tampoco ayuda: el
reporte anual lee todas las líneas. Acelerarlo pide reescribir el reparto de
dinero, que no compensa por un segundo en un reporte anual.

## Mejoras

### Panel de Trabajadores

Ahora trae de las jornadas solo lo que la pantalla usa (tiendas visitadas y el
total de cada venta). Las líneas y los pagos se piden al abrir un día en
«Ventas por día».

| Con el año cargado | Antes | Después |
| --- | ---: | ---: |
| Datos que viajan a la pantalla | 11,5 MB | 2,2 MB |
| Tiempo del servidor | 468 ms | 340 ms |
| Abrir el detalle de un día | — | 16 ms |

### Reportes por categoría y por producto (migración 061)

Base inventada de 114.000 ventas / 456.000 líneas en 12 meses, equipo con otras cargas
(`node scripts/medir-reportes.mjs`; mínimo de 3 corridas; solo sirve comparar antes y después):

| 12 meses | Antes | Después |
| --- | ---: | ---: |
| Por categoría | 8,9 s | 6,5 s (−28 %) |
| Por producto | 6,7 s | 6,5 s (−4 %) |

Qué cambió: una sola pasada por las líneas, suma por variante antes de unir con productos y
categorías, total vendido directo de `sales`, e índice de cobertura `idx_sale_items_report_cover`
(la lectura sale ordenada y solo del índice). Los totales son idénticos (pruebas de equivalencia).
Los índices por sí solos no bastan: con 12 meses se leen todas las ventas, así que el costo está
en la aritmética numérica del reparto. Bajar de 3 s en este volumen pide otra cosa (p. ej. un
resumen diario precalculado), que sería una función nueva.

### Probado y descartado

- **Reportes anuales (primer intento).** Se reescribieron «por categoría» y «productos más
  vendidos» para leer las líneas una sola vez, con una prueba que daba el mismo
  dinero al centavo. No fueron más rápidos de forma clara: el tiempo está en la
  aritmética exacta del reparto (descuento e IVA por línea).
- **Restauración en paralelo** (`pg_restore --jobs`): más lenta en este equipo.
  Sobre la base de 5 años, 56–77 s como está ahora y 68–138 s en paralelo.

## Varios años

Mismo escenario con 3 y 5 años (80.820 y 134.730 ventas), antes de la mejora del
panel.

| | 1 año | 3 años | 5 años |
| --- | ---: | ---: | ---: |
| Base de datos | 140 MB | 398 MB | 635 MB |
| Respaldo (sin cifrar) | 11,9 MB · 2,6 s | 35 MB · 7 s | 58 MB · 11 s |
| Restauración | 12–14 s | 32 s | 50 s |
| Importar una jornada | 0,3–0,5 s | 0,4 s | 0,6–1,6 s |
| Mismo día cerrado otra vez | 0,4–0,6 s | 0,8 s | 1,2–1,3 s |
| Ventas: primera página | 6 ms | 18 ms | 22–27 ms |
| Kardex: último mes | 58 ms | 89 ms | 130–150 ms |
| Reportes a 30 días (el peor) | 127 ms | 97 ms | 120 ms |
| Por categoría, un año | 1,2 s | 1,2 s | 1,2–1,3 s |
| Por categoría, dos años (el máximo) | — | 2,4 s | 2,3–2,5 s |
| Ventas por resolver | 0,2 s (90) | 0,7 s (270) | 1,1–1,5 s (450) |

- Lo de cada día (importar, ventas, reportes de 30 días, inventario) se mantiene
  por debajo de 2 s con 5 años.
- Los reportes dependen del rango que se pide, no de los años guardados.
- Lo que crece con la historia es el respaldo y la restauración: unos 12 MB y
  10 s más de restauración por año. Reserva al menos el doble del tamaño de la
  base libre en disco, porque restaurar conserva una copia de la anterior.
- «Ventas por resolver» solo se hace lenta si se acumulan cientos sin resolver.

## Para vigilar

- El panel de Trabajadores crece con el número de vendedores.
