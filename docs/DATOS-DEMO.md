# Datos de demostración: dulcería, un vendedor, una semana que se pasa del inventario

Sirve para probar a mano el consolidado de ventas con una base pequeña y que se pueda repetir.
Todo sale de `npm run demo:datos` y se genera con el código real del celular
(`buildMobileWorkdays`, `parseInventorySnapshot`, `signWorkdays`). **No toca ninguna base de datos**:
solo escribe archivos en la carpeta `demo-datos/` (o la que indiques).

## Qué contiene

- **10 productos** de dulcería colombiana con SKU, categoría, costo, precio y existencias bajas
  (60, 40, 30, 80, 12, 25, 24, 30, 40, 20). Los códigos de barras son EAN-13 válidos de prueba (`77099000…`).
- **1 vendedor**: `camilo.demo` (Camilo Restrepo (demo)), con 4 tiendas ficticias de ruta
  (clientes 9001 a 9004) incluidas en el inventario.
- **7 jornadas**, del 2026-12-08 al 2026-12-14 (ayer inclusive). Hoy (2026-12-15) no tiene jornada.
  Cada día tiene entre 2 y 4 ventas, y visitas (con y sin venta). Hay un descuento (12-12), una venta
  anulada (12-10) y visitas sin venta con motivo.
- **Sobreventa deliberada**: 8 de los 10 productos se venden por encima de lo que había (tabla abajo).
  Trululú y cocada alcanzan.
- Firmadas con una **clave de prueba** fija (el celular real tiene la suya).

## Archivos generados (`demo-datos/`)

| Archivo | Para qué |
|---|---|
| `Inventario_2026-12-07_demo.json` | Inventario que se carga en el celular (con las 4 tiendas). |
| `Configuracion_camilo.demo.json` | Configuración del vendedor para el celular (vía Drive). |
| `productos-pc.xlsx` | Los mismos 10 productos con las mismas existencias, para importar en el PC (Inventario, Importar). |
| `jornadas/Jornada_camilo.demo_<día>_expshift.json` | Una jornada firmada por día (7 archivos). |
| `Semana-completa_firmada.json` | Las 7 jornadas en un solo archivo (`{ "workdays": [...] }`). |
| `CashFlow-Sync/` | Carpeta lista para copiar a Drive: `inventario/` y `jornadas/camilo.demo/`. |
| `celular-de-prueba.json` | `device_id`, clave pública y huella del celular de prueba. |
| `resultados-esperados.md/.json` | Las tablas de este documento. |

## Cómo usarlo

### 1. Preparar el PC

1. Importa `productos-pc.xlsx` en Inventario. Los productos y las existencias deben ser los mismos
   que los del inventario del celular; si no, el consolidado no refleja lo esperado.
2. En Trabajadores crea el perfil con ID **`camilo.demo`** (el PC pide el perfil antes de recibir la jornada).

### 2. Cargar el inventario en el celular

- Manual: en el celular, «Recibir inventario» y elige `Inventario_2026-12-07_demo.json`.
- Por Drive: copia `CashFlow-Sync/inventario/` a la carpeta de sincronización; el celular lo toma al abrir.
  El celular debe tener como vendedor `camilo.demo` (o carga `Configuracion_camilo.demo.json`).

El inventario real del PC («Enviar inventario») trae además un `snapshot_id` para comparar precios;
el de la demo no, así que el PC compara con el catálogo actual (los precios coinciden).

### 3. Importar las jornadas en el PC

- Manual: Trabajadores, Recepción de jornadas, elige los archivos de `jornadas/` (o `Semana-completa_firmada.json`).
- Por Drive: copia `CashFlow-Sync/jornadas/camilo.demo/` a la carpeta de sincronización y usa «Traer de Drive».

**Vincular el celular de prueba (paso manual).** Al recibir la primera jornada firmada, el PC muestra que el
celular no está vinculado, con su huella. Compárala con la de este documento y pulsa Vincular.
Si «Exigir firma» está apagado, el archivo se acepta de todos modos.

<!-- DISPOSITIVO:INICIO -->
- Identificador del celular (`device_id`): `movil-camilo.demo`
- Huella: `9BD5-991E-3621-4BBB`
- Clave pública: `2ebe47d489c985a2865d700780b0be0c561e6a98a28d87a832d3505648f27f63`
<!-- DISPOSITIVO:FIN -->

## Qué esperar

En el PC, las ventas de ruta **entran aunque dejen el stock en negativo** («ya ocurrió»): no son «Ventas por
resolver». Se espera:

- 23 ventas importadas, 1 omitida (la anulada del 12-10) y 0 rechazadas.
- Aviso «Productos en negativo» con los 8 productos de la columna «Queda» negativa.
- En el consolidado, los totales por día y por producto de las tablas siguientes.

«Ventas por resolver» aparece solo si algo falta de verdad (por ejemplo, un código de barras que no existe
en el PC). Para verlo, importa el xlsx sin alguna fila (p. ej. el arequipe) y reimporta las jornadas: esas
ventas quedan por resolver hasta que crees el producto y pulses Reintentar.

<!-- RESULTADOS:INICIO -->
**Por día** (ventas completadas; las anuladas no cuentan):

| Día | Visitas | Ventas | Anuladas | Unidades | Total vendido |
|---|---:|---:|---:|---:|---:|
| 2026-12-08 | 4 | 3 | 0 | 64 | $66.800 |
| 2026-12-09 | 4 | 4 | 0 | 87 | <!-- RESULTADOS:INICIO -->01.750 |
| 2026-12-10 | 4 | 3 | 1 | 73 | $83.350 |
| 2026-12-11 | 4 | 4 | 0 | 93 | $93.850 |
| 2026-12-12 | 4 | 3 | 0 | 58 | $63.000 |
| 2026-12-13 | 3 | 2 | 0 | 37 | <!-- RESULTADOS:FIN -->9.250 |
| 2026-12-14 | 4 | 4 | 0 | 52 | $64.400 |
| **Semana** | **27** | **23** | **1** | **464** | **$502.400** |

**Por producto** (existencias del inventario cargado contra lo vendido en la semana):

| Producto | Código de barras | Existencias | Vendido | Queda | Faltante | Se pasa desde | Ingreso |
|---|---|---:|---:|---:|---:|---|---:|
| Bon Bon Bum fresa unidad | 7709900000013 | 60 | 117 | -57 | 57 | 2026-12-11 | $45.800 |
| Chocolatina Jet 12 g | 7709900000020 | 40 | 58 | -18 | 18 | 2026-12-11 | $37.700 |
| Gomas Trululú 80 g | 7709900000037 | 30 | 22 | 8 | - | - | $48.400 |
| Colombina Coffee Delight unidad | 7709900000044 | 80 | 82 | -2 | 2 | 2026-12-14 | <!-- RESULTADOS:FIN -->0.500 |
| Arequipe 250 g | 7709900000051 | 12 | 16 | -4 | 4 | 2026-12-12 | $88.000 |
| Cocada unidad | 7709900000068 | 25 | 21 | 4 | - | - | <!-- RESULTADOS:FIN -->7.300 |
| Bocadillo veleño 100 g | 7709900000075 | 24 | 33 | -9 | 9 | 2026-12-12 | $72.600 |
| Maní confitado 50 g | 7709900000082 | 30 | 41 | -11 | 11 | 2026-12-12 | $61.500 |
| Supercoco unidad | 7709900000099 | 40 | 42 | -2 | 2 | 2026-12-14 | $46.200 |
| Jumbo Jet 30 g | 7709900000105 | 20 | 32 | -12 | 12 | 2026-12-11 | $54.400 |

Productos que se pasan del inventario: **8 de 10**.
<!-- RESULTADOS:FIN -->

Importes en pesos. El «Queda» negativo es lo que el celular y el PC deben mostrar tras importar toda la semana.

## Regenerar

```
npm run demo:datos                      # escribe en demo-datos/ y actualiza las tablas de este documento
npm run demo:datos -- --salida C:/otra  # solo escribe en otra carpeta
```

Los datos de entrada (productos, tiendas, plan de ventas) están en `src/demo/datosDemo.ts`; la firma de prueba,
en `src/demo/firmaDemo.ts`. El resultado es idéntico en cada corrida. `npx vitest run src/demo` comprueba:
jornadas válidas, firmas verificables, nombres de Drive, y que el consolidado esperado coincide con
`consolidate` y `stockImpact` del código real.

## Lo que no se verificó

- La importación real en el PC (`import_workday_sales`, `inspect_workday_file`, vincular, «Productos en
  negativo», «Ventas por resolver») vive en la rama del PC (`recuperacion-ayer-v1`) y necesita su base de
  datos; esta rama del celular no la contiene. Lo descrito arriba sale de leer ese código, no de ejecutarlo.
- `productos-pc.xlsx` se armó sobre `plantilla_inventario.xlsx` con las 12 columnas que lee el PC, pero no se
  importó en una app real.
- La firma de prueba usa Ed25519 de `node:crypto` en lugar de la orden nativa de Rust; ambas dan la misma
  clave y firma para la misma semilla (lo fija una prueba con los valores de la prueba de Rust).

## Escenario «equipo» (5 vendedores, Tequendama)

`npm run demo:equipo` genera 5 jornadas firmadas (una por vendedor, 2026-12-15), el `LEEME.md` y el SQL
`demo-equipo-preparar.sql` del PC (flag `--sql`). Datos en `src/demo/equipoDemo.ts`; claves de prueba
derivadas del id del vendedor. No importa nada: se importa a mano en Trabajadores → Recepción de jornadas.
