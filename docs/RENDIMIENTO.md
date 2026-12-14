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

Ninguna operación es claramente lenta, así que **no se cambió código ni se
añadieron índices**. «Vacía» son 3 jornadas; «llena», el año completo. Cada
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

## Para vigilar

- **Panel de Trabajadores**: envía a la pantalla las jornadas completas de 60
  días (11,5 MB con 3 vendedores). No crece con los años, pero sí con el número
  de vendedores. Si al abrirlo se nota lento en el equipo de la tienda, habría
  que enviar solo los campos que la pantalla usa.
- El tiempo de respaldo y restauración crece con los años de historia.
