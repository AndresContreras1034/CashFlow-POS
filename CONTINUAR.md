# URGENTE: continuar donde se dejó (2026-12-13, noche)

El trabajo de `trabajadores-sin-demo` ya está **fusionado en `recuperacion-ayer-v1`**.
La CI de su último commit (`f22c419`) pasó en verde. No está en ninguna versión
publicada y **nunca se probó con la app abierta**.

Base: `d5c1a87` (versión 0.1.3).

## Qué se hizo

| Commit | Contenido |
|---|---|
| `e4ec010` | Nota: la pantalla Trabajadores demo bloqueaba el piloto |
| `39d843a` | Fuera las pantallas y la ayuda de caja |
| `6d0d474` | Fuera la pantalla Ventas (el PC no vende) y el arqueo en pantalla |
| `b2e484d` | Pendientes: el PC no lleva caja ni vende |
| `71fdef9` | Trabajadores, tiendas, ausencias y jornadas en PostgreSQL (**migración 046**) |
| `7f830a0` | Trabajadores, mapa de Clientes y Reportes sin datos ficticios |
| `6272cc6` | Fuera el módulo de caja del backend (tablas y datos se conservan) |
| `56c7e61` | Reporte de ventas por vendedor |
| `8bede4c` | `cargo fmt` (solo formato, 31 archivos) |
| `5a46042` | Dos fallos de jornadas antiguas y `cashDifference` sin uso |

Los dos fallos (revisión de la sesión del celular), corregidos con prueba:

- a) Lo importado antes de la migración 046 no salía en el panel (`payload` nulo).
  Al reimportar el mismo archivo ahora se guarda.
- b) Los vendedores rellenados por la migración quedaban con el ID como nombre.
  Al importar toman el nombre real; un nombre puesto en el PC no se toca.

## Qué está probado y qué no

Sobre el código de `5a46042` (el último):

- Backend: `cargo test` completo, **493 pruebas, 0 fallos**; las dos jornadas reales
  del celular siguen importando.
- `cargo clippy --all-targets -- -D warnings` y `cargo fmt --check`: limpios.
- Frontend: `tsc` sin errores y 290 pruebas en verde; `vite build` pasó con `7f830a0`.
- CI en GitHub sobre `f22c419`: en verde.
- **No probado: la app en ejecución.** Ni Trabajadores, ni la importación desde la
  pantalla, ni el mapa, ni Reportes, ni anular desde el historial.
- No probadas: las jornadas grandes que generó la sesión del celular.
- La CI corre clippy y pruebas; **no** corre `cargo fmt --check`.

## Rendimiento medido (datos inventados, compilación de depuración)

| | 3 meses | 6 meses | 12 meses |
|---|---|---|---|
| Ventas | 27.000 | 60.000 | 114.000 |
| Reporte por categoría | 1,8 s (90 d) | 1,4 s | 3,4 s |
| Productos más vendidos | 0,7 s (90 d) | 1,1 s | 3,2 s |
| Historial, primera página | < 15 ms | 11 ms | 25 ms |
| Panel de jornadas (60 d) | — | 0,2 s | 0,3 s |
| Copia | — | — | 5 s, 18 MB |
| Restauración | — | — | 28 s |

Restauración verificada: 42 tablas comparadas; solo `backup_history` queda con una
fila menos (el registro de la propia copia no va dentro de ella).

Importar una jornada: 60 ventas 0,6 s; 250, 1,7 s; 500, 4–9 s; 1.000, 12 s;
2.000, 37 s (de 7–9 ms por venta a 18). Lo normal (60 ventas) va bien. **Causa sin
confirmar**: toda la jornada es una sola transacción, con un savepoint y un candado
por venta y muchas actualizaciones de las mismas filas de stock (con 5 productos
distintos fue más lento que con 30 o 300, pero no explica todo). **Riesgo no
probado**: esos candados se acumulan; con varios miles de ventas en un archivo
PostgreSQL puede quedarse sin tabla de candados.

## Pendientes, en orden

1. Hecho (2026-12-14): revisado el importador y la migración 046 y fusionada la rama.
2. **Probar la app con una base de PRUEBA nueva**, no la de desarrollo, porque
   aplica la migración 046. En PowerShell, en la carpeta de la rama:

   ```powershell
   createdb -h localhost -U postgres cashflow_apptest
   $env:DATABASE_URL = "postgresql://postgres:<contraseña>@localhost:5432/cashflow_apptest"
   npm run tauri dev -- --config '{\"identifier\":\"com.toonk.pos.prueba\"}'
   ```

   La variable tiene prioridad sobre los `.env`, y el identificador distinto evita
   compartir configuración y copias con la app real. Revisar: importar una jornada
   del celular, vendedor nuevo, asignar tiendas, ausencias, mapa de Clientes,
   reporte por vendedor, historial con anulación. Borrar la base al terminar.
3. Importar las jornadas grandes (60/500/2000) con sus 50 productos
   (`productos-de-carga.json`, stock mínimo 1.300). Estaban en una carpeta temporal
   de la sesión del celular; si ya no están, pedir que las genere de nuevo.
4. **Publicar 0.1.4** con esto (`docs/PUBLICAR_VERSION.md`). La 0.1.3 no lo incluye.
5. Ensayo de actualización y vuelta atrás en un equipo de prueba.
6. Después: acelerar la importación grande y los reportes de 12 meses; registrar en
   auditoría las altas y asignaciones de trabajadores.

## Cambios del 2026-12-14

- Altas, cambios y asignaciones de trabajadores quedan en la auditoría (`3e0f6c7`,
  CI en verde). Las ausencias no se registran.
- El celular ya firma las jornadas (`e6a4afd`, rama del celular). **Vincular cada
  celular en Ajustes antes de importar su primera jornada**, aunque «Exigir firma»
  esté apagado. Al reinstalar la app o cambiar de celular, revocar el vínculo
  anterior.

## Lo que solo puede hacer el usuario

- Revisar el borrador del release en GitHub y **promover** la versión al canal
  `rutas-pc-estable`.
- El ensayo en un equipo de prueba y la instalación en la distribuidora.
- Respaldo de las claves (ver §2 de `PENDIENTES.md`).
- Importar una jornada hecha por un celular real.
- Confirmar que no quiere nada de caja en el PC al ver la app.

## Lo que NO se debe hacer

- **No promover `rutas-pc-v0.1.2`** (lleva la clave de licencias anterior).
- No instalar 0.1.3 en la distribuidora dándola por definitiva: todavía muestra la
  pantalla Trabajadores de demostración y la caja.
- No editar migraciones ya publicadas (la 046 solo se puede tocar antes de publicarla).
- No probar contra la base de trabajo ni con datos reales.
- No mezclar con `main` ni con la rama del celular; `WorkdayExport` v1 no cambia sin
  avisar a la otra parte.
- No borrar carpetas `target` sin que el usuario lo pida.

## Restos en este PC

En el worktree hay, fuera de git: una copia de `src-tauri/.env`, un `dist/`
de relleno y un enlace `node_modules` a la carpeta principal. Si se quita el
worktree, quitar antes el enlace con `rmdir node_modules` (no borrar su contenido).
Las pruebas reutilizan `CARGO_TARGET_DIR` = `src-tauri\target` de la carpeta
principal.
