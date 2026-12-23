# Reglas comunes para TODO agente (leer primero)

Idioma: español. Proyecto: CashFlow POS (PC = Tauri+Rust+PostgreSQL+React/TS; celular = Tauri Android+SQLite+React/TS). Carpeta raíz: C:\Users\AndresContreras\Downloads\Proyectos-codigo. Lee también PROMPT-ORQUESTACION-AGENTES-2026-12-22.md y BACKLOG-GRANDE-2026-12-22.md (la sección de tu ítem).

**Base de código (ya integrada y verde):** PC = rama `feat/pc-integracion` (worktree `wt-pc-integracion`, repo `CashFlow-POS-ayer`); celular = `feat/movil-integracion` (worktree `wt-movil-integracion`, repo `CashFlow-POS-vmobile`). Tu trabajo va en TU rama y TU worktree, creados desde esas ramas: `git -C CashFlow-POS-ayer worktree add -b <rama> ../<wt> feat/pc-integracion` (o con CashFlow-POS-vmobile y feat/movil-integracion). node_modules por junction: `cmd //c "mklink /J <wt>\node_modules <repo>\node_modules"`. NO edites en wt-*-integracion (es del coordinador) ni en las carpetas del dueño CashFlow-POS-ayer / CashFlow-POS-vmobile (puede estar ejecutando `tauri dev`: no uses su carpeta de trabajo, su target ni sus procesos).

**Prohibido:** push, --force, APK, tocar `src-tauri/Cargo.toml` o `public_key.pem` ajenos, claves, la base real, desplegar el relé, borrar lo que no creaste, matar procesos que no lanzaste.

**Semáforo (un camión pesado a la vez):** todo cargo/clippy/pruebas BD por `node C:\Users\AndresContreras\Downloads\Proyectos-codigo\turno.mjs pesado -- <cmd>` con `CARGO_INCREMENTAL=0` y `CARGO_TARGET_DIR=...\Proyectos-codigo\target-<tuNombre>` (bórralo al terminar). Pruebas de BD PC: `node scripts/probar-bd.mjs --no-fail-fast --test <nombre>` (`--lib` para unitarias). tsc/vitest por `turno.mjs ligero -- <cmd>`. Siempre en segundo plano con salida a archivo en ...\Proyectos-codigo\logs-<tuNombre>\ y lees el resultado del archivo. Agrupa pruebas en pocas corridas, clippy `--all-targets -- -D warnings` UNA vez al final y repite las suites afectadas si cambias código por clippy. La suite completa la hace el coordinador. La cola del camión puede ser larga: sé paciente, no la saltes.

**Calidad (requisitos del dueño):** (1) TODO botón da feedback visible (ActionButton/useAction/ConfirmActionButton, animación o sonido; errores también); (2) texto en rem; (3) rendimiento: nada que escale mal con miles de ventas; (4) integridad e idempotencia en lo que viaja por JSON: qué viaja, con qué clave, qué pasa si llega dos veces o fuera de orden; (5) el celular debe seguir entendiendo PC viejo y el PC al APK viejo (capacidades); (6) dinero: pruebas exhaustivas, redondeos exactos; (7) migraciones numeradas: 081 la toma «proveedor↔producto»; las siguientes libres (082…) las pide el coordinador: verifica en el árbol que el número no exista y no lo reutilices.

**Commits** (uno por parte lógica) terminan SIEMPRE con:
Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01LXFVFqW7pgKvb6Bk95RYSg

**Informe final (corto):** rama(s), commits, qué hace, resultados REALES leídos de los archivos de log (no de memoria), decisiones por defecto, qué NO probaste (pantalla real, Android: dilo), riesgos, y qué debe revisar el coordinador. Los informes de solo lectura se escriben además en un archivo .md en la raíz.
