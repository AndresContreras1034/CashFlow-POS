# Traspaso para trabajar desde otro PC — 2026-12-29

Léelo entero antes de tocar nada. Después lee `docs/diseno/BACKLOG-PENDIENTE-2026-12-29.md` (qué queda).

## Dónde empezar
- PC: rama **`feat/pc-integracion`** (la más completa). Celular: rama **`feat/movil-integracion`** (= `movil-dulceria`).
- `git fetch origin && git switch -c trabajo origin/feat/pc-integracion` (o la del celular). No trabajes directo sobre `desktop-dulceria`: en GitHub todavía está en la versión del 25-12, sin el rol por día, sin las listas de Cuentas más cómodas y sin esta fusión.
- Migraciones del PC: 001 a 100. La siguiente libre es **101**. Esquema SQLite del celular: V14.
- Tras clonar: `npm ci` (jsdom y Testing Library están declarados en `package.json`).

## Qué contiene `feat/pc-integracion`
Todo lo del 22 al 24-12 (reportes de valor, rendimiento 094–096, respaldos, fiados abiertos, `rolePerDay` encendido, Cuentas) **más** el trabajo del 25-12 que otro equipo subió: abonos sin duplicar (099), reposición de comisión de nómina por devolución anulada (100), avisos de error de lectura, plazo de informes de devolución. Se fusionaron sin conflictos de texto.

## Qué está verificado y qué no
- Celular: tsc 0, vitest 184 archivos / 1.659 pruebas, al subir `e2fc8e38`.
- PC: la combinación de ambos lados (**`e89a4238`**) se estaba verificando con la suite Rust completa y clippy al escribir esto. **Sin verificar hasta que se confirme**; antes de apoyarte en dinero (abonos, nómina) corre `node scripts/probar-bd.mjs --no-fail-fast` y `cargo clippy --all-targets -- -D warnings`.
- Nada se ha visto en una pantalla ni en un celular real (APK `b81fe7c` sin probar).

## Reglas que no se rompen
1. **Nunca `--force`.** No empujes nada sin que el dueño lo pida. Fusiona solo con avance simple (`--ff-only`) en las ramas del dueño.
2. **No toques ni comitees** `src-tauri/Cargo.toml` ni `src-tauri/src/modules/licensing/public_key.pem` si aparecen modificados: son cambios locales del dueño.
3. **Sin claves**: keystore, `.env`, `.env.local`, secretos del relé. No los leas en voz alta, no los copies a logs ni docs.
4. **Base de datos real: no la toques.** Para pruebas usa una base descartable en localhost (el puerto 5433 es la de desarrollo del dueño: no escribas ahí sin su orden).
5. **No despliegues el relé** ni tomes sus secretos sin orden explícita del dueño.
6. Cambios de **dinero** (ventas, fiados, nómina, devoluciones): léelos con cuidado y prueba con la suite completa; no te fíes de resúmenes.
7. Un trabajo pesado de Rust a la vez (la suite completa tarda ~25–30 min).
8. Los botones deben dar respuesta visible y no duplicar con doble toque.

## Cosas que conviene saber
- **GitHub Actions está en rojo por facturación**, no por código («recent account payments have failed…»). Cada rama empujada dispara el CI y gasta minutos: sube pocas ramas.
- **Datos Demo**: la base local del dueño tiene 30 tiendas «Demo ·» asignadas al trabajador Andres y 11 ventas de entrega que descuentan stock real. Script en la rama `feat/pc-seed-tiendas-andres` (`--borrar` las quita). Borrarlas antes de producción.
- Fin de línea: git avisa «LF will be replaced by CRLF» en Windows; es ruido, no un cambio.
- Pruebas que usan fechas: usa fechas relativas, no fijas (dos pruebas fallaron al pasar el 30-12).

## Decisiones del dueño aún abiertas (no las tomes por él)
Roles en el PC, comisión de nómina en ventas anuladas ya liquidadas (H5/H6), comisión sobre vendido vs cobrado, devoluciones en reportes, regla de stock bajo, producción en el PC del cliente. Detalle y valores por defecto en el backlog.

## Qué hacer primero
1. Confirmar con el dueño en qué va a trabajar este PC.
2. Verificar la suite del PC (arriba) si aún no hay resultado.
3. Siguiente trabajo útil por orden: pantalla de nómina NOM-6..9; el reporte del dueño «Proveedor → Productos se ve roto» (no se reprodujo: pregúntale qué ve); alinear el estimado de devolución fraccionada del celular con el PC.
