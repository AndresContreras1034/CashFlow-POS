> **HISTÓRICO:** nota de traspaso del 2026-12-14 (rama entonces llamada `recuperacion-ayer-v1`, hoy `desktop-dulceria`). El estado actual está en `PENDIENTES.md` y en `..\BACKLOG-VIVO-2026-12-21.md`.

# Continuar donde se dejó (2026-12-14)

El trabajo está en `recuperacion-ayer-v1`. Incluye `trabajadores-sin-demo` y
`rendimiento-pc` fusionadas, la versión 0.1.4 **sin etiquetar ni publicar** y
**nunca se ha probado con la app abierta**.

El historial de git se reescribió el 2026-12-14 para quitar líneas de coautor:
los identificadores anteriores a ese día ya no valen. Los de abajo son los nuevos.
No hacer `pull` forzado ni mezclar clones antiguos.

## Qué se hizo

| Commit | Contenido |
|---|---|
| `8bc12c5` | Nota: la pantalla Trabajadores demo bloqueaba el piloto |
| `f3979df` | Fuera las pantallas y la ayuda de caja |
| `f1e1ff5` | Fuera la pantalla Ventas (el PC no vende) y el arqueo en pantalla |
| `c0e950f` | Pendientes: el PC no lleva caja ni vende |
| `aa9fd83` | Trabajadores, tiendas, ausencias y jornadas en PostgreSQL (**migración 046**) |
| `23f992c` | Trabajadores, mapa de Clientes y Reportes sin datos ficticios |
| `b3155af` | Fuera el módulo de caja del backend (tablas y datos se conservan) |
| `c3b6fbb` | Reporte de ventas por vendedor |
| `7ad4599` | `cargo fmt` (solo formato, 31 archivos) |
| `a3e851f` | Dos fallos de jornadas antiguas y `cashDifference` sin uso |

Los dos fallos (revisión de la sesión del celular), corregidos con prueba:

- a) Lo importado antes de la migración 046 no salía en el panel (`payload` nulo).
  Al reimportar el mismo archivo ahora se guarda.
- b) Los vendedores rellenados por la migración quedaban con el ID como nombre.
  Al importar toman el nombre real; un nombre puesto en el PC no se toca.

## Qué está probado y qué no

- CI de `recuperacion-ayer-v1` en verde: `tsc`, `vitest`, build, `clippy` y
  `cargo test` con PostgreSQL. La CI no corre `cargo fmt --check`.
- Jornadas: dos archivos reales del celular (sin firma) y uno armado y firmado
  como lo hace el celular (`tests/workday_phone_signed.rs`).
- **No probado: la app en ejecución** (Trabajadores, importar desde la pantalla,
  mapa, Reportes, anular desde el historial, imprimir).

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

La importación grande se mejoró después de estas medidas (migración 047 y sin
candado por venta).

## Pendientes, en orden

La lista completa está en `PENDIENTES.md`. Lo más urgente:

1. **Publicar 0.1.4** (`docs/PUBLICAR_VERSION.md`): etiquetar, probar el
   instalador y promover.
2. **Probar la app con una base de PRUEBA nueva**, no la de desarrollo. En
   PowerShell, en la carpeta de la rama:

   ```powershell
   createdb -h localhost -U postgres cashflow_apptest
   $env:DATABASE_URL = "postgresql://postgres:<contraseña>@localhost:5432/cashflow_apptest"
   npm run tauri dev -- --config '{\"identifier\":\"com.toonk.pos.prueba\"}'
   ```

   La variable tiene prioridad sobre los `.env`, y el identificador distinto evita
   compartir configuración y copias con la app real. Revisar: importar una jornada
   de un celular real (vincularlo antes), vendedor nuevo, asignar tiendas,
   ausencias, mapa de Clientes, reporte por vendedor, historial con anulación e
   impresión. Borrar la base al terminar.
3. Instalar en un equipo de prueba: copia de seguridad, restauración y
   actualización con vuelta atrás.

## Decisiones

- La toma de inventario se retiró a propósito: no restaurarla.
- El PC no lleva caja ni vende.
- El secreto del actualizador (`TAURI_SIGNING_PRIVATE_KEY`) ya existe en GitHub.

## Lo que solo puede hacer el usuario

- Revisar el borrador del release en GitHub y **promover** la versión al canal
  `rutas-pc-estable`.
- El ensayo en un equipo de prueba y la instalación en la distribuidora.
- Respaldo de las claves (ver §2 de `PENDIENTES.md`).
- Importar una jornada hecha por un celular real.
- Confirmar que no quiere nada de caja en el PC al ver la app.

## Lo que NO se debe hacer

- **No promover `rutas-pc-v0.1.2`** (lleva la clave de licencias anterior).
- No instalar 0.1.3 en la distribuidora: todavía muestra la pantalla Trabajadores
  de demostración y la caja.
- No editar migraciones ya subidas; los cambios de esquema van en una nueva.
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
