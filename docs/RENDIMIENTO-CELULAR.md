# Rendimiento del celular con varios años de uso

Medido el 2026-12-14 en un emulador Android x86_64 (3 GB de memoria, sin
ventana), con la compilación de **depuración**. Sirve para comparar antes y
después; **no son los tiempos de un celular real**.

## Datos de la prueba

Generados con el código de la app, no copiados de un negocio real. Cada año son
300 días, 30 tiendas al día y 10 líneas por venta. Catálogo de 500 productos.

| | 3 años | 5 años |
|---|---|---|
| Ventas | 27.000 | 45.000 |
| Informes de visita | 27.000 | 45.000 |
| Jornadas cerradas | 899 | 1.499 |
| Base de datos | 174 MB | 289 MB |

Las ventas de hoy (30) sin enviar y las 3 últimas jornadas sin confirmar.

## Respaldo

| | 3 años, antes | 3 años, ahora | 5 años, antes | 5 años, ahora |
|---|---|---|---|---|
| Tamaño del archivo | 152 MB | **10,1 MB** | 237 MB | **16,8 MB** |
| Hasta elegir carpeta | 8,9 s | 0,2 s | 15 s | 0,2 s |
| Escribir el archivo | 78 s | 18 s | 120 s | 28 s |
| Memoria máxima del WebView al guardar | | 294 MB | 1.722 MB | 296 MB |
| Restaurar | 11,6 s | 14,9 s | sin medir | 23 s |
| Memoria máxima del WebView al restaurar | 541 MB | 320 MB | sin medir | 336 MB |

- La app no se cerró en ninguna prueba.
- Restaurar el comprimido tarda algo más porque el archivo se lee dos veces:
  la primera solo comprueba y la segunda escribe.
- Un archivo cortado (9 de 16,8 MB) se rechaza en 1,9 s sin cambiar la base.
- Un `.json` del formato anterior (50,9 MB, 9.000 ventas) se restaura en 5,5 s.
- Después de guardar y restaurar 5 años se comparó la base con la original:
  iguales, salvo la venta y la visita registradas durante la prueba.
- Los datos de prueba se repiten mucho. Con datos reales el comprimido puede
  pesar más que aquí.

## Pantallas

| Acción | 3 años, antes | 3 años, ahora | 5 años, antes | 5 años, ahora |
|---|---|---|---|---|
| **Guardar una visita** | **más de 85 s, sin terminar** | 0,03 s | sin medir | 0,03 s |
| Arranque en frío hasta ver las cifras | 5,1 a 6,2 s | 4,4 a 4,5 s | 6,8 a 7,7 s | 4,1 a 4,8 s |
| Jornada | 1,1 a 1,4 s | 0,3 s | 1,9 a 2,1 s | 0,4 s |
| Inicio | 0,9 a 1,1 s | 0,3 s | 1,4 a 1,5 s | 0,4 s |
| Historial de jornadas | 0,45 s | 0,02 s | 1,0 s | 0,02 s |
| Historial de ventas | 0,4 a 0,5 s | 0,05 s | 0,8 s | 0,04 a 0,3 s |
| Historial de ventas, «Todo» | 0,23 s | 0,22 s | 0,34 a 0,44 s | 0,36 s |
| Visitas | 0,7 a 0,9 s | 0,7 s | 0,8 a 1,1 s | 0,7 s |
| Vender e Inventario | menos de 0,15 s | igual | menos de 0,15 s | igual |
| Registrar una venta | | | | 0,2 s |
| Cerrar jornada | | 0,4 s + 1 s | | |

El primer arranque después de actualizar la app tarda más (5,8 s con 3 años y
8,1 s con 5) porque prepara los índices. Solo pasa una vez. Sin ningún dato, la
app arranca en 2,5 a 2,9 s.

## Qué se corrigió

Con un año de datos:

1. **Guardar el respaldo cerraba la app.** Ahora se escribe por partes.
2. **Restaurar tardaba minuto y medio.** Ahora hasta 200 filas por instrucción.
3. **Jornada e Inicio se trababan** por cálculos repetidos en cada informe.
4. **La pantalla se desplazaba** dejando la cabecera fuera.

Con varios años:

5. **Respaldo comprimido** (gzip del propio WebView, sin librerías), generado y
   leído por partes (`src/utils/backupFile.ts`). Una fila por línea y una línea
   final con los totales: si falta, el archivo se cortó. Los `.json` antiguos se
   siguen restaurando.
6. **Guardar una visita volvía a escribir todos los informes.** Ahora solo el
   que cambió.
7. **Las pantallas leían todo el historial.** Ahora cargan los informes de hoy,
   los que faltan por enviar y los diez últimos.
8. **Migración 3**: índice de ventas por día y tablas resumen de lo enviado
   (`sent_sales`, `sent_reports`, `shifts`), que la base mantiene sola. No van en
   el respaldo porque se rehacen a partir de `exports`. No se borra historial.

`WorkdayExport` v1 no cambió. El archivo de un día con 30 ventas pesa unos
70 kB, así que comprimirlo no hace falta.

## Lo que queda

- El arranque con datos tarda cerca de 2 s más que sin ellos.
- Importar un respaldo `.json` antiguo sigue leyéndolo entero en memoria: solo
  afecta a archivos ya guardados con versiones anteriores.
- **Exportar mis informes** arma todo el historial en memoria (45.000 informes
  con 5 años).

## Lo que solo se sabe con un celular real

- Los tiempos: un celular de gama baja puede ser bastante más lento que el
  emulador, y la compilación de publicación, más rápida que la de depuración.
- Si guardar y restaurar aguantan con 3 GB de memoria o menos y otras apps abiertas.
- Guardar y leer el respaldo en Drive, y adjuntarlo en correo o WhatsApp.
- Si el selector de otros fabricantes deja elegir el archivo `.json.gz`.
- Batería, temperatura y almacenamiento casi lleno.

## SQLite: filtros del historial y catálogo con 50.000 ventas (esquema 4)

Medido con `src/db/mobileDb.bench.test.ts` (`BENCH_SALES=5400,50000 BENCH_OUT=archivo
npx vitest run src/db/mobileDb.bench.test.ts`), SQLite de Node en memoria, 500
productos, 30 ventas sin enviar. Es un PC con otra compilación en marcha: sirve
para comparar, no como tiempo del celular. Milisegundos, mediana de 5 (el cierre es 1 sola).

| Operación | 5.400 antes | 5.400 ahora | 50.000 antes | 50.000 ahora |
|---|---|---|---|---|
| Catálogo (`listProducts`) | 262 | 175 | 491 | 137 |
| Ventas, página 1 sin filtro | 2 | 4 | 16 | 12 |
| Ventas de un día | 0,4 | 0,3 | 1,1 | 1,3 |
| Ventas de un vendedor | 175 | 6 | 2.124 | 51 |
| Ventas por medio de pago | 321 | 18 | 2.415 | 290 |
| Ventas por estado | 5 | 5 | 25 | 6 |
| Filtros combinados | 308 | 33 | 607 | 313 |
| Registrar una venta | 186 | 140 | 502 | 128 |
| Cierre / envío pendiente | 491 | 485 | 597 | 129 |

Qué cambió (migración 4, `PRAGMA user_version = 4`):
- Índice `sales_creator` (vendedor, estado, total): contar y sumar sin abrir el JSON.
- Tabla `sale_methods` (medio, venta) con disparadores y relleno de lo existente;
  reemplaza el `json_each` por venta del filtro de medio de pago. Se rehace desde
  `sales`, no va en el respaldo.
- El stock ya NO sumaba todas las ventas (solo las que el PC aún no descuenta). Lo
  que sí recorría era `sent_sales` entera por cada consulta; ahora se evalúa por
  jornada. El resultado es idéntico (prueba de equivalencia con el SQL anterior).
- No se cambió el cálculo del stock a incremental: no hacía falta y arriesgaba descuadres.

Pendiente: el cierre de 5.400 ventas (485 ms) es una sola medida y varía; el filtro
combinado con medio de pago sigue leyendo las ventas del medio.
