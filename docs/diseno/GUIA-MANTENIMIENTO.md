# Guía de mantenimiento (para quien herede el proyecto) — 2026-12-24

Corta y práctica. Solo describe lo que el código hace hoy; los detalles están en los documentos que se nombran.
Complementa el README (sección «Guía rápida de entorno y pruebas»).

## 1. Cómo correr las pruebas
| Qué | Comando (desde la raíz) |
|---|---|
| Tipos | `node_modules/.bin/tsc --noEmit` |
| Pantalla / lógica | `npm run test` (vitest). Los `*.dom.test.tsx` necesitan `jsdom` y `@testing-library`, ya declarados en `package.json`: hay que haber hecho `npm ci`. |
| Rust contra una base desechable | `node scripts/probar-bd.mjs [--no-fail-fast] [--lib] [--test <archivo>]` — crea un PostgreSQL temporal (nunca toca la base real ni su servicio) y lo borra al terminar. Archivos de pruebas en `src-tauri/tests/`. |
| Una prueba `#[ignore]` (auditorías de escala, repros) | `node scripts/probar-bd.mjs --test scale_audit -- --ignored --nocapture` |
| Lint de Rust | `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings` (estricto: un `import` sin usar falla) |
Las pruebas de base usan `#[sqlx::test(migrations = "./migrations")]`: cada prueba recibe una base nueva con TODAS las
migraciones aplicadas.
Consejos: compilar Rust es pesado; con varias copias del repo usa un solo `CARGO_TARGET_DIR` compartido y
`CARGO_INCREMENTAL=0`. Con PostgreSQL 16–18 instalado basta (hacen falta `initdb` y `pg_ctl`).

## 2. Migraciones
- `src-tauri/migrations/NNN_nombre.sql`, numeradas (hoy hasta **098**). Se aplican solas al abrir la app
  (`db/connection.rs`, `sqlx::migrate!`). **No tienen reversa.**
- Antes de aplicar pendientes sobre una base existente la app hace un respaldo (`db/pre_migration.rs`, tipo
  «previo a migrar»); si ese respaldo falla, **no se migra** y se explica el motivo.
- Una migración ya publicada no se edita (sqlx guarda su suma de control): se agrega una nueva. Dos ramas que
  tomen el mismo número chocan al integrar: renumera la que no se haya publicado.
- sqlx compila SIN base (`SQLX_OFFLINE=true`, caché en `src-tauri/.sqlx`). Una consulta nueva con `query!`/`query_as!`
  exige regenerar la caché (`cargo sqlx prepare`); el proyecto prefiere `sqlx::query(...)` sin macro para no
  depender de ella.
- Dinero: siempre enteros (centésimas), nunca decimales flotantes.

## 3. Capacidades y contratos con el celular
- El PC declara lo que entiende en `agenda.json` → `capabilities` (`src-tauri/src/modules/agenda/capabilities.rs`).
  Son constantes de compilación (`CAP_*`). Una capacidad apagada **no viaja** y el archivo queda byte a byte igual
  (hay pruebas que lo fijan).
- Regla: el celular solo emite lo nuevo si el PC lo declaró; el PC acepta de más y valida (tolerante hacia atrás).
- Contratos escritos: `docs/CONTRATO-VIAJE-INTEGRIDAD.md`, `CONTRATO-VENTAS-DEVOLUCIONES-EDICION.md`,
  `CONTRATO-DEVOLUCIONES-FIADO.md`, `docs/diseno/CONTRATO-SIN-CLAVE.md`. Las pruebas cruzadas viven en
  `src-tauri/tests/cross_contract_*.rs` con archivos reales en `src-tauri/tests/data/cross/`.
- Para ENCENDER una capacidad: ver `docs/diseno/LISTA-ACTIVACION-CAPACIDADES-2026-12-24.md` (qué falta probar antes).

## 4. Dónde están las constantes de activación
| Qué | Dónde | Hoy |
|---|---|---|
| fiados, ediciones, atribución, arrepentimiento, relé automático | `agenda/capabilities.rs` (`CAP_FIADOS`, `CAP_SALE_EDITS`, `CAP_RETURN_ATTRIBUTION`, `CAP_REGRET`, `CAP_RELAY_AUTO_LINK`) | 1 |
| venta fraccionada | `CAP_FRACTIONAL_SALES` (se lee al importar) | 0 |
| detalle de entrega, rol por día | `CAP_DELIVERY_DETAIL`, `CAP_ROLE_PER_DAY` (si la rama está integrada) | 0 |
| «inventario incluye hasta la venta N» | `workday_import/applied.rs` → `APPLIED_THROUGH_ENABLED` | false |
| «fiados abiertos por venta» | `workday_import/open_credit.rs` → `OPEN_CREDIT_ENABLED` | false |
Cambiar una constante cambia lo que se publica a los celulares: se hace en un commit aparte, con la prueba del JSON
actualizada y un respaldo previo.

## 5. Respaldos
- Código en `src-tauri/src/modules/backup/` (programado, con la app cerrada por la tarea de Windows
  `CashFlow POS - Backup`, manual, espejo, retención, verificación). Procedimiento de soporte: `docs/RESPALDO-CLAVES.md`
  y `docs/RESTAURACION.md`.
- Archivos `cashflow_AAAA-MM-DD_HHMMSS.dump` o `.dump.enc` (AES-256) en `Documentos\CashFlow-Backups`; log en
  `%LOCALAPPDATA%\CashFlow\logs` (14 días).
- La contraseña de cifrado NO se recupera: sin ella el `.dump.enc` no se abre. Decisión de copias/recuperación de la
  clave = del dueño (`docs/RESPALDO-CLAVES.md`).
- Retención de respaldos previos a migrar: 2 como mínimo y 30 días (`retention.rs`).

## 6. Mapa rápido del código
- Rust: `src-tauri/src/modules/<módulo>/{handlers,service,repository,dto}.rs` (comandos Tauri → servicio → SQL).
  Errores al usuario con `AppError` (el de base de datos es genérico a propósito).
  Importación de jornadas del celular: `modules/sales/workday_import/`. Sincronización: `modules/drive_sync/`
  (Drive y relé). Agenda/entregas: `modules/agenda/`.
- Pantalla: `src/pages/<Pantalla>/`, componentes en `src/components/`, lógica pura probable en `src/utils/`,
  llamadas a Rust en `src/services/*.service.ts`.
- Botones que hacen algo: `ActionButton`/`useAction` (feedback, sin doble clic); lecturas de apoyo: `useRead`
  (`utils/readState.ts`) para no mostrar 0 cuando falló la lectura.

## 7. Antes de entregar un cambio
`tsc --noEmit` · `npm run test` · `probar-bd.mjs` (al menos los archivos tocados) · `clippy -D warnings` ·
si hay migración nueva, pruébala sobre una copia de una base real y haz respaldo antes de abrir la app.

## 8. Cosas que NO se hacen sin decisión del dueño
Claves y su copia de recuperación; encender capacidades; reglas de nómina/comisión sobre devoluciones; cambios en
cómo se abonan los fiados. Están anotadas en `REVISION-DINERO-2026-12-24.md` y `AUDITORIA-SEGURIDAD-2026-12-24.md`.
Nota: el README aún dice «migraciones 001 a 081»; ya van hasta 098.
