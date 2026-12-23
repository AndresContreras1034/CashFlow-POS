# Fixtures F-12 — jornadas fraccionarias del celular → PC

Generadas por `src/test/crossContract.generate.test.ts` (escenario en `src/test/crossScenarioFraccion.ts`) con el código REAL del
celular (`createSale`, `saveReturnReport`, `editSale`, `closeWorkday`), capacidad `fractionalSales` encendida solo en el contexto de la
prueba, clave de prueba [7; 32] (`public_key` ea4a6c63…d22c). Regenerar: `CROSS_FIXTURES_WRITE=1 [CROSS_FIXTURES_PC_DIR_FRACCION=<dir PC>] npx vitest run src/test/crossContract.generate.test.ts`.
Línea fraccionaria en el JSON: `quantity: 0` + `quantity_milli` (entero). Línea entera: solo `quantity`.

Inventario de partida (`inventoryFraccion()`): «Queso · Caja» `7700000000067`, `fractional:1`, `stock_milli` 10 000 (10 u), precio 333 300 centésimas ($3.333); «Chocolatina» `7700000000050`, stock 200, precio 100 000 ($1.000); `currency_decimals` 0. Tienda `TDA:12`.

Importes en centésimas (COP, paso 100; `lineAmount` = mitad hacia afuera de cero, un solo redondeo).

| Archivo | Contenido | Valores esperados |
|---|---|---|
| `13-fraccion-ventas.json` | F1 (local 1): 0,75 «Caja» (`quantity_milli` 750) con descuento de línea 16 700 + 2 chocolatinas enteras + descuento global 10 000 | línea Caja: bruto 250 000 (333 300×0,75=249 975→250 000), `subtotal` línea 233 300; chocolatinas 200 000; `sale.subtotal` 450 000; `discount` 26 700; **total 423 300**; pago efectivo 423 300 |
| | F2 (local 2): 0,5 «Caja» (500), pagada en parte + fiado | línea 166 700 (166 650→166 700); total 166 700 = efectivo 66 700 + fiado 100 000 (`creditSales[0].amount` 100 000) |
| | F3 (local 3): 0,5 «Caja», pagada completa (se edita después) | línea/total 166 700 |
| `14-fraccion-devolucion.json` | `returnReports[0]`: regret de 0,25 de F1 (`quantity:0`, `quantity_milli:250`), `saleLocalId` = 1, `saleTotal` 423 300 | **valor exacto de la devolución = 77 800** ($778): neto de la línea 233 300 × 250/750 = 77 766,67 → 77 800 (`returnValue`); el PC debe devolver +0,250 de stock |
| `15-fraccion-edicion.json` | `saleEdits[0]` de F3 (ya enviada en el 13): 0,5 → 0,75 (`quantity_milli` 750), revisión 1 | línea nueva 250 000; total nuevo 250 000; Δ importe **+83 300** ($833); Δ stock −0,250 |

Stock restante partiendo del inventario dado, tras importar 13, 14 y 15 en el PC: «Caja» = 10 000 − 750 − 500 − 750 = **8 000 milli (8,0)** antes de la devolución; con la devolución validada (+250) = **8 250**. Chocolatina = 200 − 2 = **198**. (La prueba del celular afirma 8 000 y 198: la devolución no mueve el stock local, la repone el PC al validar.)

## No generado
- Con la capacidad apagada no hay fixtures: las ventas solo enteras ya existen en `../movil-a-pc/`.
- La edición (15) viaja en un archivo aparte: el PC debe importar primero el 13. No se genera la variante «edición antes que su venta».
