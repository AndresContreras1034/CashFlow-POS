# Estructura de Proyectos-codigo (actualizado 2026-12-23)

## Repos del dueño (NO tocar)
- `CashFlow-POS-ayer` (rama desktop-dulceria) y `CashFlow-POS-vmobile` (movil-dulceria): repos que comparten el mismo `.git`; de ellos cuelgan los worktrees `wt-*`.
- `rele-render`, `CashFlow-POS`, `CashFlow-POS-v1rutas-update`, `CashFlow-POS-dc7dc93`, `CashFlow-POS-main-compare-4f81318b` (worktrees/copias del mismo repo), y el resto de proyectos antiguos (backend*, Proyecto_Brand, Tourism-Ai, etc.): proyectos propios, fuera de la sesión de agentes.

## Worktrees `wt-*` (carpetas de trabajo de git, una por tarea de agente)
- Integración (conservar): `wt-pc-integracion` (feat/pc-integracion), `wt-movil-integracion` (feat/movil-integracion), `wt-rele-perf`.
- Agentes vivos al limpiar: `wt-pc-cuentas`, `wt-movil-inventario-vista`, `wt-pc-proveedor-productos`.
- Pendientes de decidir (rama NO fusionada o cambios sin commitear): `wt-movil-perf`, `wt-pc-batch`, `wt-pc-perf`, `wt-movil-feedback`, `wt-movil-m4` (ver LIMPIEZA-2026-12-23.md).
- Las ramas de los worktrees eliminados siguen existiendo en git (nada se perdió). Recrear: `git -C CashFlow-POS-ayer worktree add ..\wt-pc-p1 feat/pc-p1` y luego enlazar node_modules (`mklink /J node_modules <repo>\node_modules`) o `npm ci`.

## Logs
- `logs-integ-pc`, `logs-apk`, `logs-cuentas`, `logs-proveedor-productos`: logs recientes/en uso, en su sitio.
- `integ12-tsc.txt`, `integ12-vt.txt`: última integración (también copiados al archivo).
- `_ARCHIVO-LIMPIEZA-2026-12-23\logs\`: todos los `logs-*` cerrados (y copia de logs-integ-pc/logs-apk) y `logs\sueltos\` (125 archivos *.txt/*.log/*.err/*.sh sueltos). Reversible: basta moverlos de vuelta.
- `_ARCHIVO-LIMPIEZA-2026-12-23\dudosos\`: cosas de origen incierto (auth-*.txt, temp html, logo_*.bin, aa, capturas-ui-*, previews...). El dueño decide si borrar.

## Documentos de coordinación (conservar)
ESTADO-SESION.md, DIARIO.md, PENDIENTES-USUARIO.md, BACKLOG-*.md, PREAMBULO-*, PROMPT-*, GUIA-*, DISENO-*, AUDITORIA-*, MAPA-DE-RAMAS-*, RESPALDO-*.patch, `turno.mjs` y `.turnos\` (cola de turnos de agentes), `APK-2026-12-23\` (APK firmado).

## Regenerar lo borrado
- **Worktrees**: `git worktree add` (arriba). **Targets** (compilaciones): se recrean compilando (`cargo build`/`npm run ...`). **Logs**: en `_ARCHIVO-LIMPIEZA-2026-12-23`.

## Regla de higiene para futuras sesiones
1. Todo lo generado por agentes va en una única carpeta `_trabajo\`: `_trabajo\wt\` (worktrees), `_trabajo\target\` (compilaciones), `_trabajo\logs\` (logs y salidas sueltas). Nada de `wt-*`, `target-*`, `logs-*` ni `*.txt` en la raíz.
2. Al cerrar una tarea: si su rama está fusionada y `git status` limpio → `git worktree remove` (nunca rm -rf; quitar antes la junction node_modules con `rmdir`), y `git worktree prune`.
3. Nunca borrar ramas ni usar `--force`. Archivar logs en vez de borrarlos.
