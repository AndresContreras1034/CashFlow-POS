# Guía paso a paso — PC de mesa (proyecto ya existente, pero desactualizado)

Para leer por el usuario y para ejecutar por la sesión de Claude que corre en ese equipo. **Regla de oro: nada de borrar, formatear ni forzar nada.** Si algo no cuadra, parar y avisar.
Estado de GitHub (subido el 23-12 desde el portátil, sin `--force`): `desktop-dulceria` y `feat/pc-integracion` = **4541e18**; `movil-dulceria` y `feat/movil-integracion` = **2344dd5**.

## Paso 1 — Mirar qué hay (solo lectura)
En cada copia del proyecto que exista en este equipo (puede haber una para el PC y otra para el celular):
```
git status --short
git branch --show-current
git log --oneline -1
git remote -v
```
Anota: rama actual, último commit y si hay **cambios sin guardar**. Si `git status` muestra cambios, **no los pierdas** (paso 2).

## Paso 2 — Poner a salvo lo local (solo si había cambios)
```
git switch -c rescate-pc-mesa-23dic
git add -A
git commit -m "Rescate de cambios locales antes de actualizar"
```
(No se usa `git stash`, no se descarta nada. Después se vuelve a la rama que toque con `git switch`.)

## Paso 3 — Traer lo nuevo
```
git fetch --all --prune
```
Es inofensivo: solo descarga. Con red de 600 Mbps tarda segundos.

## Paso 4 — Dejar la rama de integración actualizada (sin tocar la tuya)
No se edita en el clon principal. Se crean carpetas de trabajo (worktrees) fuera de cualquier carpeta que sincronice Drive/OneDrive (p. ej. `D:\dev\`):
```
git worktree add D:\dev\wt-pc-integracion     origin/feat/pc-integracion     --detach
git worktree add D:\dev\wt-movil-integracion  origin/feat/movil-integracion  --detach
```
(`--detach` evita choques con ramas locales viejas. Para trabajar en una tarea: `git worktree add -b feat/<tarea> D:\dev\wt-<tarea> origin/feat/pc-integracion`.)
Si el clon principal ya tiene `desktop-dulceria` vieja y **sin cambios locales**, se puede avanzar sin forzar: `git switch desktop-dulceria` y `git merge --ff-only origin/desktop-dulceria`. Si no es avance simple, **parar y avisar**.

## Paso 5 — Dependencias (una vez)
En el clon principal: `npm ci`. Luego enlazar a cada worktree (en vez de reinstalar):
```
cmd /c mklink /J D:\dev\wt-pc-integracion\node_modules <clon>\node_modules
cmd /c mklink /J D:\dev\wt-movil-integracion\node_modules <clon>\node_modules
```
(Si el PC y el celular usan clones distintos, cada uno con su `node_modules`.)

## Paso 6 — Comprobar el entorno (solo lectura)
Copiar esta carpeta (`TRASPASO-PC-MESA`) al equipo y ejecutar: `node verificar-entorno.mjs`. Para ver temperatura y desgaste del disco, ejecutarlo en una terminal **de administrador**. Enviar el resultado al usuario.
Necesario: Node, git, Rust + PostgreSQL 16-18, y para el APK un **JDK 21 o 17 independiente** (no el 25). **No arrancar el emulador ni Android Studio.**

## Paso 7 — Variables para no saturar el disco (el M.2 es el límite)
Antes de cualquier compilación, en la misma terminal:
```
set CARGO_INCREMENTAL=0
set CARGO_PROFILE_DEV_DEBUG=0
set CARGO_TARGET_DIR=D:\dev\target-compartido
set TURNO_CUPO_PESADO=1
set TURNO_CUPO_LIGERO=3
```
Un solo `target-compartido` para todas las tareas, **sin borrarlo**. Un solo trabajo pesado a la vez (`node turno.mjs pesado -- <comando>`). Mantener ≥ 20-25 % del disco libre; si baja de 20 GB, parar y avisar.

## Paso 8 — Primera prueba cronometrada (no es trabajo de desarrollo)
En `wt-pc-integracion`, por el semáforo y en segundo plano:
```
node ..\turno.mjs pesado -- node scripts/probar-bd.mjs --test presentations_integration
```
Anotar cuánto tarda en frío y cuánto en caliente (segunda vez). Enviar los dos tiempos al usuario: así se compara con el portátil (aquí, en frío, entre 20 y 45 min).

## Paso 9 — Cómo devolver resultados al portátil (para poder verificarlos)
Los resultados NO se resumen de memoria. Cada corrida deja su log en un archivo de texto y se sube a una rama aparte, solo texto:
```
git switch --orphan resultados-pc-mesa   (primera vez)
git add logs\<tarea>-<fecha>.txt
git commit -m "logs: <tarea>"
git push origin resultados-pc-mesa
```
(Solo logs pequeños; nunca binarios, claves ni la base de datos. Nunca `--force`.)

## Lo que NO se hace sin permiso del usuario
Instalar o borrar programas, tocar BIOS/drivers, abrir accesos remotos, subir ramas de código, usar `--force`, copiar claves/`.jks`/`.env.local`/`public_key.pem`.
