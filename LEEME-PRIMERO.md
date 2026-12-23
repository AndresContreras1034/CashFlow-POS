# Traspaso al PC de mesa (R7 · 32 GB · RX 6550 XT) — LEER PRIMERO

Este paquete lo prepara la sesión del portátil (coordinador) para que la sesión del PC de mesa continúe el trabajo. **No es una orden de trabajo hasta que el usuario lo diga**: primero se prepara el entorno y se verifica; luego el usuario da la señal.

## 0. Contexto en 10 líneas
- **CashFlow POS**: app de escritorio PC (Tauri + Rust + PostgreSQL + React/TS) + app móvil de vendedores (Tauri Android + SQLite + React/TS) + relé en Cloudflare (`rele-render`, sin remoto, NO se despliega).
- **Un solo remoto GitHub** (`AndresContreras1034/CashFlow-POS`) con ramas de las dos apps: PC = `desktop-dulceria` / `feat/pc-integracion`; celular = `movil-dulceria` / `feat/movil-integracion`. Las ramas `feat/*` por tarea se fusionan en las dos de integración.
- El coordinador (portátil) trabaja con **un agente por tarea en su propio worktree**, y todo lo pesado de Rust pasa por el semáforo `turno.mjs`.
- Este paquete contiene: `verificar-entorno.mjs` (solo lectura), el semáforo `turno.mjs`, y copias de los documentos de coordinación (backlog, estado, reglas, diseños).
- El cuello de botella del portátil era el disco (compilaciones de Rust desde cero, 20-45 min cada una). El PC de mesa lo resuelve con disco/CPU/RAM.

## 1. Entorno de este equipo (a verificar, no asumir)
El usuario cree que tiene: Rust, Node, PostgreSQL (una sola versión, entre 16 y 18), Android Studio (con un emulador Pixel que **NO se debe ejecutar: satura el disco**) y un Java de versión desconocida.
Ejecuta `node verificar-entorno.mjs` (solo lee) y comprueba:
1. **Node ≥ 20, npm, git**.
2. **Rust** estable + `rustup target add aarch64-linux-android` (solo para el APK, al final).
3. **PostgreSQL 16-18**: `scripts/probar-bd.mjs` crea una instancia temporal con `initdb` de la versión más nueva en `Program Files\PostgreSQL` o la que indique `PG_BIN`. Cualquiera de 16-18 sirve. Debe haber `initdb.exe` y `pg_ctl.exe`.
4. **Java**: Gradle de este proyecto **no acepta JDK 25**. Hace falta **17 o 21** (el JBR de Android Studio, `...\Android Studio\jbr`, suele ser 21). `JAVA_HOME` solo al compilar Android.
5. **Android SDK + NDK** (`ANDROID_HOME`, `NDK_HOME`): solo para el APK final. No arrancar el emulador.
6. Disco: pon `CARGO_TARGET_DIR` y los worktrees en el disco más rápido, fuera de carpetas sincronizadas por Drive/OneDrive.
**No instales ni cambies nada sin avisar al usuario.** Reporta qué falta.

## 2. Cómo se trae el código (requiere que el usuario autorice el push desde el portátil)
```
git clone https://github.com/AndresContreras1034/CashFlow-POS.git <carpeta>\CashFlow-POS
cd <carpeta>\CashFlow-POS
git fetch --all
# Trabajo SIEMPRE en worktrees; no se edita en el clon principal:
git worktree add ..\wt-pc-integracion  feat/pc-integracion
git worktree add ..\wt-movil-integracion feat/movil-integracion
```
- `npm ci` una vez en el clon principal y enlazar `node_modules` a cada worktree con una junction (`cmd /c mklink /J <wt>\node_modules <clon>\node_modules`), igual que en el portátil. Cada worktree tiene su propio `src-tauri\target` salvo que se fije `CARGO_TARGET_DIR` (recomendado: uno por tarea, se borra al terminar).
- La rama de cada tarea nueva se crea desde la integración: `git worktree add -b feat/<tarea> ..\wt-<tarea> feat/pc-integracion`.

## 3. Lo que NO está en git y NO debe copiarse por chat ni por git
`keystore.properties` y el `.jks` de firma del APK, `.env.local` (código de Drive), `src-tauri/src/modules/licensing/public_key.pem` real, claves de respaldo, la base de datos real. **Los mueve el usuario a mano si hacen falta; tú no los pides ni los copias.** Para desarrollo y pruebas no hacen falta: `probar-bd.mjs` usa PostgreSQL temporal. El APK firmado lo construye el usuario/coordinador al final.

## 4. Reglas que se mantienen (ver `PREAMBULO-AGENTES-2026-12-23.md`)
- Nunca `--force`; push solo cuando el usuario lo pida; nunca desplegar el relé; nunca tocar la base real.
- **Semáforo**: todo `cargo`/clippy/pruebas BD por `node turno.mjs pesado -- <cmd>` (variables `CARGO_INCREMENTAL=0`, `CARGO_TARGET_DIR`); TS/vitest por `turno.mjs ligero`. En este equipo se pueden subir los cupos: `TURNO_CUPO_PESADO=2` y `TURNO_CUPO_LIGERO=4` (variables de entorno; por defecto 1 y 3). Mide CPU, RAM y disco antes de lanzar más agentes (regla: CPU < 70 %, RAM libre > 3 GB, disco ≥ 20 GB).
- Cada commit termina con las dos líneas de atribución del preámbulo. Informes con resultados LEÍDOS de los logs.
- Migraciones PC: la última integrada es **081**; **082 = casilla «Caja» (venta fraccionada)**, **083 = endurecimiento final**, **084 = código automático de presentaciones** (si hace falta). Celular SQLite: la siguiente es **V11** (venta fraccionada). Verifica el árbol antes de numerar.

## 5. Estado y cola (ver BACKLOG-ESTIMADO-2026-12-23.md y BACKLOG-GRANDE-2026-12-22.md §12-§19)
Ver el apartado «ESTADO AL CIERRE DE LA FASE» al final de este archivo (lo actualiza el coordinador del portátil al terminar la fase). Resumen de la cola: venta fraccionada paso a paso (`DISENO-VENTA-FRACCIONADA-2026-12-23.md`, pasos F-3…F-13, con QOE-05 del teclado decimal primero), coherencia de «inactivo» (`AUDITORIA-INVENTARIO-INACTIVO-2026-12-23.md`), hallazgos QoE (`QOE-*.md`), y el backlog B/C.

## 6. Primeras acciones sugeridas en este equipo (sin lanzar trabajo)
1. `node verificar-entorno.mjs` y enviar el resultado al usuario.
2. Preparar el clon y los dos worktrees de integración (tras el push).
3. `npm ci` y comprobar `npx tsc --noEmit` en el PC (ligero). NO correr el emulador.
4. Una prueba corta de Rust para medir el tiempo de compilación en frío: `node scripts/probar-bd.mjs --test <una suite pequeña>` por `turno.mjs pesado` y anotar cuánto tarda.
5. Esperar la orden del usuario antes de abrir agentes de desarrollo.

---
## ESTADO AL CIERRE DE LA FASE (actualizado por el coordinador del portátil)
Subido a GitHub el 23-12 (sin --force): desktop-dulceria y feat/pc-integracion = 4541e18; movil-dulceria y feat/movil-integracion = 2344dd5. Pendiente de fusionar y subir después: núcleo numérico de la venta fraccionada (feat/pc-fracc-1, feat/movil-fracc-2) y código automático de presentaciones (feat/pc-presentacion-codigo). Ver GUIA-PC-MESA-PASO-A-PASO.md.

---
## ANEXO — Cuidado del disco (datos del usuario, 23-12)
El SSD M.2 del PC de mesa también tiende a saturarse, aunque CPU (mucho más potente) y RAM (el doble) sobran; existe además un HDD de refuerzo. El usuario eliminará el emulador y Android Studio para dar margen. Consecuencias y reglas:
1. **Cupo del camión: NO subirlo todavía.** Mantener `TURNO_CUPO_PESADO=1` (el cuello de botella es el disco, no la CPU). Se puede probar `TURNO_CUPO_LIGERO=4` (TypeScript casi no escribe). Subir el pesado solo si se mide que el disco aguanta.
2. **Un único `CARGO_TARGET_DIR` compartido** para todas las tareas (p. ej. `D:\...\target-compartido`, en el SSD), y **no borrarlo** al terminar cada tarea. Con el semáforo en cupo 1 nunca hay dos compilaciones a la vez, así que es seguro; las dependencias de crates se compilan una sola vez en vez de una por agente (en el portátil cada rama compilaba todo desde cero: 20-45 min y GB de escrituras).
3. **Menos escritura por compilación:** `CARGO_INCREMENTAL=0` (ya se usa) y `CARGO_PROFILE_DEV_DEBUG=0` como variable de entorno (sin tocar ningún `Cargo.toml`): quita la información de depuración, que es lo más voluminoso. Si hace falta ver trazas detalladas, se activa de nuevo para esa corrida.
4. **PostgreSQL temporal de las pruebas:** `scripts/probar-bd.mjs` ya lo arranca con `fsync=off`, pero crea su carpeta en el directorio temporal del sistema (`%TEMP%`, normalmente el SSD). Se puede redirigir con la variable `TEMP`/`TMP` al HDD o a un disco RAM *solo para esa corrida* (más lento en HDD; en RAM, rapidísimo pero ocupa memoria: con 32 GB cabe). **No instalar discos RAM sin avisar al usuario.**
5. **Qué mandar al HDD:** logs (`logs-*`), archivo de limpieza, worktrees que no se usan, copias de respaldo, `node_modules` NO (lecturas pequeñas masivas: dejarlo en el SSD).
6. **Java y Android al borrar Android Studio:** el JBR 21 que usábamos para Gradle viene DENTRO de Android Studio y desaparecerá. Para el APK habrá que tener un **JDK 21 (o 17) independiente** (p. ej. Temurin) y apuntar `JAVA_HOME` a él solo al compilar Android. El **Android SDK y el NDK NO son Android Studio**: viven en `%LOCALAPPDATA%\Android\Sdk` y deben conservarse (`platforms`, `build-tools`, `platform-tools`, `ndk\28.2.13676358`, `cmdline-tools`); borrar solo el emulador (`emulator`, `system-images`, AVDs en `%USERPROFILE%\.android\avd`). El APK firmado final puede construirse en el portátil, donde ya está todo.
7. Sin emulador no se prueba la interfaz del celular en ejecución: las pruebas de pantalla real las hace el usuario en su celular físico.
