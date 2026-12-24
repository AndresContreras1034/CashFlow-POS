# Diagnóstico de respaldos y restauración — CashFlow POS PC (2026-12-23)

Solo lectura de código en `wt-pc-integracion\src-tauri\src\modules\backup\` (+ `db\pre_migration.rs`, `db\connection.rs`, `lib.rs`, `tests\backup_restore.rs`). No se compiló, no se corrió nada, no se tocó ninguna base. Todo número de tiempo es **estimación** (sección 2.4). Rutas abajo relativas a `wt-pc-integracion\src-tauri\src\` salvo que se indique.

---

## 0. Hallazgo previo: el mensaje «pg_dump tardó demasiado» NO existe en el código

`grep` de «tardó demasiado» devuelve solo: `pg_tools.rs:128` (`--version`, 15 s), `:297` (verificación, «La verificación del backup tardó demasiado»), `:352` (`pg_restore --list`, «La lectura del backup tardó demasiado») y `service.rs:355` (otro backup en curso >2 min en la importación). El mensaje real del volcado es **«pg_dump superó el tiempo máximo (30 min) y se canceló»** (`pg_tools.rs:269-272`). El texto del backlog es una paráfrasis. Tampoco encontré ningún log del fallo (busqué en `logs-*`, `DIARIO.md` y las guías): **no pude ver el fallo original**, así que la causa concreta de la intermitencia de la prueba `tests\backup_restore.rs` queda como hipótesis (2.3). El DIARIO solo registra `backup_restore 1` (1 prueba) pasando en M6.

---

## 1. Cómo funciona hoy (paso a paso)

### 1.1 Respaldo (manual / programado / catch-up / previo a restaurar o importar)

1. **Disparo.** Scheduler de la app: tick cada 60 s, primer tick 120 s tras abrir salvo nivel crítico (`scheduler.rs:17-19, 36-50`). Tarea de Windows `--scheduled-backup` cada hora (`task.rs:3,177`; `lib.rs:146-…`), que llama a la misma `scheduler::run_if_due`. Decide: hora programada vencida (`status::last_due`), catch-up si el PC estuvo apagado, nivel crítico (`scheduler.rs:90-117`). Tras un fallo reintenta a los 30 min (`:20, 102-110`). Manual: `run_backup_now` (`handlers.rs:158`).
2. **Candados.** `BACKUP_LOCK` en proceso (`service.rs:64, 80-84`) y candado consultivo de PostgreSQL entre procesos app/tarea (`service.rs:384-406`; se libera solo si el proceso muere porque la conexión se cierra). El previo a importar espera hasta 2 min (`service.rs:346-360`).
3. **`execute`** (`service.rs:499-594`): crea carpeta; limpia temporales `.tmp` de >1 h en la carpeta temporal y en la de backups (`temp.rs:5-7`); escribe `LEEME.txt`; si el cifrado está activo y falta la clave **falla, nunca respalda en claro** (`:518-525`); localiza `pg_dump` (`pg_tools::locate`, `pg_tools.rs:198`, exige versión ≥ servidor).
4. **`produce`** (`service.rs:598-633`):
   1. `pg_dump --format=custom --compress=6 --lock-wait-timeout=60000 --file <tmp>` con timeout fijo `DUMP_TIMEOUT = 30 min` (`service.rs:28`, `pg_tools.rs:237-283`). Proceso con prioridad **BELOW_NORMAL** y sin ventana (`pg_tools.rs:81-90`).
   2. `pg_restore --list` sobre el volcado, timeout 5 min (`service.rs:29`, `pg_tools.rs:287`).
   3. Si hay cifrado: AES-256-GCM por bloques de 1 MiB con clave Argon2id (64 MiB, 3 pasadas) (`crypto.rs:1-30, 78-…`), `sync_all` (`crypto.rs` ~línea 183), **descifrado completo de verificación** `crypto::verify_file` (`service.rs:616`), y borrado del volcado en claro. El claro va a `%LOCALAPPDATA%\CashFlow\tmp`, nunca a la carpeta de backups (puede ser OneDrive) (`service.rs:542-549`, `temp.rs:15-24`).
   4. Rechaza tamaño 0 (`:624`), calcula SHA-256 (`:628`) y **renombra** `cashflow_backup_<uuid>.dump.tmp` → `cashflow_<fecha>.dump[.enc]` (`:629`). Escritura a temporal + rename **ya existe**.
5. Escribe `*.meta.json` (`service.rs:582`; si falla solo avisa), inserta fila en `backup_history` (`:423`), evento de auditoría (`:442`), y en segundo plano copia al «espejo» con comparación SHA-256 y envía por correo (`:444-454`, `mirror.rs:79-110`).
6. **Rotación** (`retention.rs`): por buckets día/semana ISO/mes (`keep_daily` 1-90, semanal 0-52, mensual 0-60, `service.rs:137-157`), unión de las tres políticas, **el más nuevo nunca se borra** (`retention.rs:57-59`); previos a restaurar/importar: mínimo 2 y 30 días (`:49-50`). Solo borra archivos que aparecen en `backup_history` con nombre validado (`managed_backup_path`, `:150-160`).
7. **Fallo:** se registra `insert_failure`, se borran los temporales (`service.rs:560-565`), se notifica (`:473-494`). Banner en la app según días sin éxito (`status.rs:50-62`, `BackupAlertBanner.tsx:11-60`: avisa en nivel warning/critical, falta de clave de cifrado y fallo de la restauración de prueba).

### 1.2 Respaldo previo a migrar (al abrir la app)
`db/connection.rs:41-56` → `db/pre_migration.rs`: si hay migraciones pendientes sobre una base con datos, hace dump + `pg_restore --list` + (cifrado + verificación) + rename a `cashflow_premigracion_v<n>_<fecha>.dump[.enc]`, con **los mismos topes 30 min / 5 min** (`pre_migration.rs:28-29`) y rotación de 5 (`:30, rotate`). Si falla, **no migra** y la app no abre (`connection.rs:45-55`). Escape `CASHFLOW_SKIP_PREMIGRATION_BACKUP=1`. No usa `backup_history` ni espejo ni candados.

### 1.3 Restauración (`restore/mod.rs`)
`restore` → `restore_without_restart` (candado, `:727-749`) → `restore_inner` (`:751-863`):
1. Limpia temporales y bases temporales viejas >1 h (`databases.rs:138-…`).
2. `prepare`: si es `.enc`, descifra a `%LOCALAPPDATA%\CashFlow\tmp` (`:80-112`).
3. `pg_restore --list` (5 min) y comprueba que el servidor actual ≥ el del backup (`:782-784`).
4. Crea base temporal `<live>_restoring_…` con marca de antigüedad (`databases.rs` `create_scratch`) y `pg_restore --single-transaction --exit-on-error --no-owner --no-privileges` a ella, timeout `RESTORE_TIMEOUT = 30 min` (`restore/mod.rs:35, 569-576`; `pg_tools.rs:365-413`).
5. Lee detalles y **rechaza backups de una migración más nueva que la app** (`:171-177`).
6. **Respaldo previo del estado actual** (`BackupKind::PreRestore`, otro dump completo con sus 30+5 min) — si falla, **la restauración se cancela** (`:600-607`). Única excepción: cifrado activo sin clave → se omite y se avisa; la base vieja queda en PostgreSQL (`:585-598`).
7. Aplica las migraciones pendientes a la base nueva (`:615-625`), conserva licencia/`snapshot_seq` de este equipo, ajusta carpetas inexistentes, audita (`:628-681`).
8. **Intercambio por renombrado** (`swap_databases`, `:435-521`): bloquea conexiones a la viva, `pg_terminate_backend`, `ALTER DATABASE live RENAME TO live_pre_restore_<fecha>_<id>`, luego `fresh RENAME TO live`; si el segundo renombrado falla, revierte. Se conservan las **2** bases `pre_restore` más nuevas (`:37, 523-544`).
9. Si la app muere entre los dos renombrados, `recover_startup_state` (`databases.rs:~265`) renombra de vuelta la `pre_restore` más nueva si falta la viva.
10. La app se reinicia a los 2 s (`:704-720`).

`inspect` (`:198-301`) hace los pasos 2-5 contra una base temporal y la borra: es lo que usa la **restauración de prueba semanal** (`verify.rs`: cada 7 días, reintento a 24 h; backup de los últimos 60 días; resultado en `backup_restore_checks`; fallo ⇒ banner).

### 1.4 Prueba automatizada
`tests\backup_restore.rs` (159 líneas, 1 prueba `#[tokio::test]`): base `cf_e2e_*` real, migra, inserta un cliente, `run_backup`, inserta otro, restaura y comprueba que vuelve exactamente lo guardado. No usa volumen (casi vacía) ni cifrado. Se ejecuta con `node scripts/probar-bd.mjs --test backup_restore` (servidor PostgreSQL temporal con `initdb`).

---

## 2. Por qué puede fallar «pg_dump superó el tiempo máximo»

### 2.1 El límite actual
Fijo en 30 min para el dump (`service.rs:28`, copia idéntica en `pre_migration.rs:28`), 5 min para `--list`/verificación (`:29`), 30 min para `pg_restore` (`restore/mod.rs:35`) y 5 min para `--list` de restauración (`:36`). **No dependen del tamaño ni se informan al usuario** (sin progreso). El timeout vence con `kill_on_drop` (`pg_tools.rs:83, 265-273`): mata `pg_dump`, se borra el temporal y queda un registro «failed». No hay corrupción: el archivo parcial nunca llega a nombre final.

### 2.2 Qué dispara el vencimiento (de más a menos probable)
| Causa | Mecanismo en el código | Efecto |
|---|---|---|
| **CPU/IO disputados** | `BELOW_NORMAL_PRIORITY_CLASS` (`pg_tools.rs:86`): si el POS, el navegador, el antivirus o una compilación usan CPU, `pg_dump` (un solo hilo, gzip nivel 6) avanza muy lento. En la máquina de desarrollo, con cargo/clippy corriendo en paralelo, es la explicación más plausible de una prueba intermitente. | Lentitud, no bloqueo |
| **Antivirus (Defender en tiempo real)** | Escanea cada escritura del `.tmp`, luego la lectura de `--list`, el cifrado y el SHA-256 (cuatro pasadas sobre el archivo). | Factor 1.5×-3× típico; con carpeta de OneDrive, peor |
| **Disco lento** (HDD, USB, red como destino) | `local_dir` puede ser cualquier ruta, incluida red/USB (`service.rs:116-126`). Dump + verificación + cifrado + verificación + hash = ~5 lecturas/escrituras del archivo. | Proporcional al tamaño |
| **Base grande** | Ver 2.4. Crece linealmente con ventas/movimientos. | A 3 años sigue lejos de 30 min en hardware normal |
| **Bloqueo** | `--lock-wait-timeout=60000` (60 s, `pg_tools.rs:255`): solo choca con un `ACCESS EXCLUSIVE` (migración/DDL, `VACUUM FULL`, `TRUNCATE`). Falla **antes** con otro mensaje («lock timeout»), no con «superó el tiempo». Una conexión simple con transacción abierta **no** bloquea `pg_dump`. | Error rápido, no timeout |
| **Otra conexión pesada** | Reportes largos compiten por IO; `pg_dump` usa una transacción `REPEATABLE READ` larga que retrasa autovacuum (no el dump). | Menor |
| **Conexión** | `PGCONNECT_TIMEOUT=15` (`:93`) corta el conexión, no el volcado. | Error distinto |

### 2.3 Sobre la intermitencia de `backup_restore`
No tengo el log; hipótesis (no verificada): la prueba lanza `pg_dump`/`pg_restore` reales con prioridad baja mientras el semáforo del camión mantiene compilaciones; la base de la prueba es diminuta (~80 migraciones), así que 30 min no se alcanzan por tamaño. Más probable que el «intermitente» sea otra causa (p. ej. `service::acquire` con «Hay un backup en curso» si dos pruebas comparten `BACKUP_LOCK`, o `pg_terminate_backend`/renombrado con conexiones vivas en `swap_databases`, que reintenta 20×300 ms = 6 s, `:449-478`, y sobre un host cargado puede no alcanzar). **Acción de diagnóstico:** reproducir con `--test backup_restore` 10 veces seguidas con carga de CPU y guardar el log completo; ese será el dato que falta.

### 2.4 Estimación con 157.000 ventas / 1 M de movimientos (ESTIMACIÓN, no medida)
Supuestos propios (no medí ningún tamaño real; no vi el esquema por tabla): ventas ~0,5 KB/fila → 80 MB; ítems de venta ~4 por venta × 150 B → ~95 MB; movimientos de inventario 1 M × ~150 B → 150 MB; pagos, auditoría, jornadas, sincronización, imágenes en base (si las hay) y bloat → ×2-3. **Datos de tablas ≈ 0,5-1,5 GB; base en disco con índices ≈ 1-3 GB.** `pg_dump` solo vuelca datos (no índices) y comprime.
- `pg_dump -Fc -Z6`: limitado por un hilo de gzip, ~20-50 MB/s sobre datos sin comprimir ⇒ **0,5-1,5 GB → ~15 s a 1,5 min** en SSD normal; con prioridad baja + antivirus, **2-6× más** ⇒ **~1-8 min**. El archivo final ≈ 150-500 MB.
- Verificación `--list` (solo el índice del archivo): segundos.
- Cifrado: AES-GCM por bloques ~300-1000 MB/s, domina el disco ⇒ segundos a ~1 min; verificación de cifrado, otro tanto; SHA-256 ~1-2 min con antivirus.
- **Total respaldo: ~2-12 min.** Margen frente a los 30 min: 3-15×. **Con las cifras razonables el timeout NO debería dispararse por tamaño a 3 años**; sí por disco muy lento/USB/red o CPU saturada.
- `pg_restore --single-transaction` (no admite `-j`): carga con `COPY` + **reconstruye todos los índices** ⇒ típicamente **3-8×** el tiempo del dump: **~5-30 min** para 1-3 GB. Aquí **sí hay riesgo real de superar 30 min** (`RESTORE_TIMEOUT`) en hardware modesto, y la restauración de prueba semanal (`verify.rs` → `inspect`) lo hace cada 7 días **en horas de uso** de la tienda (el tick no distingue horario).
- Restaurar desde la app = `list` + `restore` a base temporal + **otro dump completo (pre-restore)** + migraciones + swap ⇒ ~2-3× lo anterior.
- Mantenimiento antes de migrar: el respaldo previo a migrar (mismos 30 min) corre **sin progreso en el arranque**; la app parece congelada hasta que acaba.

**Qué debería escalar con el tamaño:** timeout de dump, de verificación y de restauración (hoy constantes); el espacio libre exigido; el aviso de «tardando más de lo normal»; la ventana horaria de la restauración de prueba.

---

## 3. Riesgos de PÉRDIDA DE DATOS en producción

Clasificados: 🔴 alto · 🟠 medio · 🟡 bajo. «Verificado» = leí el código; «no verificado» se dice expresamente.

| # | Riesgo | Estado hoy (con líneas) | Nivel |
|---|---|---|---|
| 1 | **Respaldo truncado/incompleto dado por bueno** | Dump con salida ≠ 0 se rechaza (`pg_tools.rs:276-281`); se verifica con `pg_restore --list` (`service.rs:607`) y, si hay cifrado, con descifrado completo (GCM detecta truncado, `crypto.rs` test `tampering_and_truncation_are_detected`). **Pero `--list` solo lee el índice**: no recorre los bloques de datos. En un `.dump` **sin cifrar** una corrupción en el cuerpo (disco, antivirus, copia) pasaría la verificación. Compensa la restauración de prueba semanal real (`verify.rs`), que sí lee todo — pero **solo del último backup, 1 vez por semana**, y no protege al backup anterior que sobrevive tras rotar. | 🟠 |
| 2 | **No se prueba el respaldo recién hecho** | Verificación inmediata = `--list`/descifrado (arriba). La restauración real a base temporal es semanal y solo del más reciente (`verify.rs:19-24, 76-89`). Un backup defectuoso puede vivir hasta 7 días como «bueno» y el anterior bueno puede haber sido rotado. | 🟠 |
| 3 | **Clave de cifrado perdida** | La clave vive solo en el Administrador de credenciales de Windows de **esa cuenta** (`secrets.rs`) y **no viaja en el respaldo** (se dice en `GUIA-INSTALACION…:65`). Si se reinstala Windows/cambia la cuenta/cambia de PC sin anotarla, **todos** los `.enc` (incluidos los de OneDrive/USB) son irrecuperables (`LEEME.txt`, `service.rs:43-44`). Mitigación existente: la app avisa si falta (`BackupAlertBanner`) y el flujo de restauración guarda la clave al restaurar (`restore/mod.rs:812-840`). No hay verificación de que la clave «guardada fuera» sea correcta ni opción de exportar un archivo de recuperación. | 🔴 (por proceso, no por código) |
| 4 | **Destino lleno (disco)** | **No hay ninguna comprobación de espacio libre** (grep de `free/disk/espacio` en `modules/backup`: 0 resultados). Un disco lleno falla a mitad, se limpian temporales (`service.rs:560-565`) y se registra fallo — **no corrompe nada**, pero (a) se pierden minutos de CPU/IO cada intento, (b) el dump en claro cifrado necesita ~2× espacio entre carpeta temporal y destino, (c) las bases `pre_restore` (hasta 2 copias completas de la base viva, `restore/mod.rs:37`) y la temporal `restoring` consumen disco de **PostgreSQL**, no del destino, y nada lo mide. El disco de PostgreSQL lleno puede detener también las **ventas**. | 🟠 |
| 5 | **La rotación borra el último bueno** | Protegido: el más nuevo nunca se borra (`retention.rs:57-59`, prueba `newest_is_never_deleted`). Pero «más nuevo» = **última fila `success` del historial**, sin comprobar que el archivo exista ni que haya pasado la restauración de prueba; la rotación se aplica **inmediatamente** después de cada éxito (`service.rs:463`), antes de que la prueba semanal valide el nuevo, y con `keep_daily=1` el anterior se borra. Sin «mantener siempre el último verificado». Además la rotación de bases `pre_restore` y de previos a migrar (5) es independiente. | 🟠 |
| 6 | **Restauración que reemplaza la viva sin copia previa** | Bien cubierto: respaldo previo obligatorio (`restore/mod.rs:600-607`) **y** la base vieja queda renombrada en PostgreSQL (2 últimas, `:37`), con recuperación al arrancar (`databases.rs`). Hueco: si el cifrado está activo y falta la clave, se omite el archivo previo (`:585-598`) y todo depende de la copia dentro de PostgreSQL; si luego se `DROP`ea (`cleanup_old`, tercera restauración) esa copia se pierde. Además las bases `pre_restore` **no están en la carpeta de backups**: no salen en copias del disco de archivos. | 🟡 |
| 7 | **Cierre de la app a mitad** | Cerrar la ventana durante un backup se bloquea (`lib.rs:389-394`); pero un cierre forzado/apagado deja `pg_dump` huérfano (Windows no mata hijos) que puede terminar escribiendo un `.tmp`; el temporal nunca se renombra a nombre final y se limpia pasada 1 h (`temp.rs`). El candado consultivo se libera con la conexión. Ningún parcial se confunde con un backup válido. Durante una restauración, entre el renombrado de la viva y de la nueva hay una ventana de milisegundos sin base; `recover_startup_state` la repara al abrir. **No verificado en ejecución** (no simulé cortes). | 🟡 |
| 8 | **Migraciones aplicadas sin respaldo previo** | Bien: si falla el respaldo previo no migra (`connection.rs:45-55`). Huecos: (a) `CASHFLOW_SKIP_PREMIGRATION_BACKUP=1` lo omite sin dejar rastro en auditoría; (b) el previo a migrar **no verifica espacio, ni está en `backup_history`, ni se copia al espejo** (se queda en el mismo disco que los datos); (c) la restauración aplica migraciones sobre la base **nueva** (`restore/mod.rs:615`), no sobre la viva, bien; (d) tope de 30 min fijo bloquea la apertura de la app sin progreso. | 🟠 |
| 9 | **Backup que se hace con la app cerrada depende de la sesión** | La tarea de Windows solo corre con sesión iniciada (`GUIA-INSTALACION…:164`) y lee `.env` de `%APPDATA%` (`lib.rs:~150`). Si el PC se apaga cada noche, el catch-up solo ocurre al abrir la app (con 120 s de retraso, `scheduler.rs:18`). | 🟡 |
| 10 | **Restauración de prueba en horario de ventas** | `verify::run_if_due` corre en cualquier tick (`scheduler.rs:57-60`) y consume IO/CPU media hora; si la restauración tarda más de 30 min falla y aparece como «respaldo no sirve» (falso positivo, banner rojo). | 🟡 |

Lo que **no pude verificar:** comportamiento real de `pg_restore --list` ante un `.dump` truncado a mitad de datos (mi lectura de PostgreSQL es que lista el TOC y no falla, pero no lo ejecuté); tiempos reales; ningún corte de energía; ningún antivirus; esquema exacto/tamaño por tabla; si `pg_dump` ≥ 17 sincroniza el archivo (`--no-sync` no está pasado, así que por defecto sí sincroniza).

---

## 4. Propuestas priorizadas

Tamaño S ≈ <½ día · M ≈ 1-2 días · L ≈ >2 días. Pruebas con la infraestructura existente (`node scripts/probar-bd.mjs --test <nombre>`; unitarias `--lib`).

### P1 — Verificación obligatoria con lectura completa del archivo (S)
Tras el dump, además de `--list`: `pg_restore -f NUL <archivo>` (lee todo el cuerpo y descomprime, sin base) **o** para sin cifrar calcular CRC leyendo todo; para cifrado ya existe. Subir `VERIFY_TIMEOUT` proporcional (P3).
- Riesgo: bajo; añade ~1× lectura (segundos-minutos). `pg_restore` a `NUL`/`/dev/null` funciona en Windows con `-f NUL`.
- Pruebas: unitaria con un dump generado por la prueba `backup_restore` truncado a mitad de cuerpo y con un byte alterado → debe fallar (cierra la duda «no verificado» de la sección 3); `probar-bd --test backup_restore`.

### P2 — Espacio libre mínimo antes de empezar (S-M)
Antes de `produce` (y en `pre_migration`/restauración): leer espacio libre del disco de destino, de `%LOCALAPPDATA%\CashFlow\tmp` y del disco de datos de PostgreSQL (`pg_tablespace_size`/`GetDiskFreeSpaceExW` vía crate `fs4`/`sysinfo` — **añadir dependencia = tocar `Cargo.toml`, requiere permiso del dueño**). Regla: libre ≥ 1,2 × tamaño de la base (`db_info.size_bytes`, `repository.rs:220`) (×2,2 si cifra y comparte disco). Error claro antes de gastar minutos; para restauración exigir ≥ 2,5 × la base (`restoring` + `pre_restore`).
- Riesgo: bajo/falsos positivos con tamaño sobreestimado (la base ocupa más que el dump comprimido: conservador, aceptable). 
- Pruebas: unitaria de la función pura `suficiente(libre, base, cifra)`; ejecutar una vez con ruta de una unidad pequeña real (manual, no cubierto por automatizada).

### P3 — Tiempos proporcionales al tamaño, con progreso (M)
`timeout = clamp(10 min + tamaño_bytes / 5 MB/s, 10 min, 4 h)` para dump; verificación y restauración con constantes por MB propias (restauración ≈ 4× dump). En vez de `wait_with_output` vigilar el **crecimiento del archivo** `.tmp`: si el archivo no crece durante N min (p. ej. 5), fallar con causa («pg_dump sin avance: disco, bloqueo o antivirus»); si crece, no matar aunque pase del tope proporcional. Emitir evento Tauri `backup-progress` (bytes escritos / tamaño estimado) y mostrarlo en `BackupSettingsForm`/banner; en `pre_migration` mostrar «Respaldando antes de actualizar…» en el arranque. Mensaje de error con tamaño, tiempo y destino.
- Riesgo: medio (toca `pg_tools::dump` usada por backup, pre-migración; UI nueva ⇒ regla de feedback visible, texto en `rem`).
- Pruebas: unitarias del cálculo; prueba con `pg_dump` falso (script que escribe lento / se cuelga) para comprobar el corte por «sin avance»; `backup_restore` sigue verde.

### P4 — Respaldo y restauración «con aviso» en «Por hacer» (S-M)
Hoy hay `BackupAlertBanner` (warning/critical por días, `status.rs:50-62`), pero **«Por hacer» (`useTodoInbox`, `PorHacer.tsx`) no incluye nada de respaldos**. Añadir tarjeta cuando: último respaldo bueno > N días (N = `warn_after_days`, default 2), último intento falló, última restauración de prueba falló o hay >30 días sin prueba, falta clave de cifrado, o el espejo está desactualizado (`mirror_last_error`). Reusar `get_backup_status` (ya existe) sin lógica nueva en Rust; contador en la bandeja.
- Riesgo: bajo; coordinar con quien mantenga `todoInbox.service.ts`/`utils/todoInbox.ts` (conteos).
- Pruebas: `PorHacer.test.tsx` / `.dom.test.tsx` (vitest por `turno.mjs ligero`) con estados simulados.

### P5 — Retención «N copias, siempre la última verificada» (M)
Guardar en `backup_history` (o `backup_restore_checks`, ya existe, `verify.rs:63-79`) cuál fue la última copia **probada con éxito**; la rotación no puede borrarla ni borrar la anterior hasta que el nuevo backup pase la verificación completa (P1/P6). Contar «N copias» (p. ej. 7 + 4 semanales + 12 mensuales) y no solo «N buckets». Comprobar existencia real del archivo antes de considerarlo «el más nuevo».
- Riesgo: medio (migración numerada para una columna `verified_at`: **pedir número al coordinador**, 082+); datos antiguos sin marca = no verificados.
- Pruebas: ampliar `retention.rs` (`--lib`) con casos «último verificado más antiguo que el nuevo»; `backup_rotation_path.rs` (`probar-bd --test backup_rotation_path`).

### P6 — Prueba de restauración mensual completa en base temporal, fuera de horario (S)
Ya existe semanal (`verify.rs`, `EVERY_DAYS=7`). Cambios: (a) correr solo en una ventana nocturna/cerrado o cuando no haya ventas recientes; (b) timeout proporcional (P3); (c) distinguir «tardó demasiado» de «archivo malo» para no dar falso rojo; (d) probar **también el previo a migrar** y el más antiguo en retención una vez al mes; (e) mantener el flujo mensual con `pg_restore` completo y el semanal ligero (P1). Registrar duración real en `backup_restore_checks` (una columna → misma migración que P5) para calibrar los tiempos con datos reales de la tienda.
- Riesgo: bajo-medio.
- Pruebas: `is_due` existente (`verify.rs` tests) ampliado; `backup_restore` con base temporal.

### P7 — Respaldo previo a migrar «de primera clase» (M)
Pasar `pre_migration` por el mismo `produce` que el servicio (elimina el código duplicado, `pre_migration.rs:156-209`), aplicar P1/P2/P3, registrar en `backup_history` (tras migrar) o en auditoría, copiar al espejo, y registrar en auditoría cuando se usa `CASHFLOW_SKIP_PREMIGRATION_BACKUP=1`.
- Riesgo: medio (arranque de la app; no hay `backup_history` aún con migraciones pendientes — por eso hoy no lo usa, `pre_migration.rs:7-9`).
- Pruebas: ya hay unitarias de `pending_versions`/`files_to_remove`; añadir prueba de extremo a extremo con base de migración parcial (probar-bd).

### P8 — Recuperación de la clave de cifrado (S proceso / M código)
Proceso: en el asistente del día cero obligar a «guardar clave» y probarla (reabrir un `.enc` con la clave tecleada). Código: botón «Exportar hoja de recuperación» (imprime/guarda la clave + instrucciones; el usuario la guarda fuera del PC) y comprobación «escribe la clave para confirmar» al definirla. No guardar la clave en la base ni en el respaldo (decisión actual correcta).
- Riesgo: bajo; sensible (no registrar la clave en logs).
- Pruebas: componente (vitest); `crypto.rs` ya cubre ida y vuelta.

Orden recomendado: **P1 → P2 → P4 → P3 → P5 → P6 → P7 → P8** (lo más barato que reduce pérdida de datos primero; P3 y P5 son los de mayor cambio).

Respuesta corta a «causa y límite» del backlog: el límite (30 min) está bien para el dump a 3 años (estimado 2-12 min), pero es **constante y ciego**, y el límite de **restauración** (30 min) sí puede quedarse corto; la intermitencia observada en la prueba es compatible con CPU/antivirus/IO disputados bajo prioridad baja, **sin confirmar** por falta de log.

---

## 5. Lo que SÍ está bien hecho

- **Escritura a temporal + `rename`** a nombre final: un parcial nunca se confunde con un backup (`service.rs:541, 629`; `mirror.rs:97-110` también con `.copiando`).
- **Verificación inmediata** `pg_restore --list` y, si cifra, **descifrado completo** antes de dar por bueno (`service.rs:607, 616`); tamaño 0 rechazado; SHA-256 sobre el archivo final (`:620-628`).
- **Cifrado correcto:** AES-256-GCM por bloques con autenticación (detecta truncado/alteración), Argon2id, sal y nonce aleatorios, formato versionado, sin clave = **falla**, nunca respalda en claro (`crypto.rs`, `service.rs:518-525`); el claro no toca la carpeta del backup (puede ser OneDrive).
- **Restauración segura:** a base temporal primero, rechaza backups de migración más nueva, respaldo previo obligatorio, renombrado con reversión, recuperación al arrancar, limpieza segura con marca de antigüedad y comprobación de actividad (`restore/mod.rs`, `databases.rs`).
- **Respaldo previo a migrar** con aborto si falla (`connection.rs:45-55`).
- **Candado doble** (en proceso + consultivo de PostgreSQL) entre app y tarea de Windows; se libera si el proceso muere (`service.rs:384-406`).
- **La rotación no borra el más nuevo**, solo borra nombres validados `cashflow_*.dump[.enc]` y ya tiene pruebas (`retention.rs`).
- **Restauración de prueba semanal** con registro (`backup_restore_checks`), reintento a 24 h y banner si falla (`verify.rs`, `BackupAlertBanner.tsx`).
- **Alertas por antigüedad** (`compute_level`), reintento a 30 min tras fallo, catch-up si el PC estuvo apagado (`scheduler.rs`, `status.rs`).
- **Copia espejo** verificada por SHA-256 y envío por correo con reintentos (`mirror.rs`, `notify.rs`); cierre de ventana bloqueado durante un backup (`lib.rs:389-394`); `LEEME.txt` con restauración manual y herramienta `--decrypt-backup`.
- **Contraseña de `pg_dump` por `PGPASSWORD`**, nunca en la línea de comandos (`pg_tools.rs:92-99`); errores en español legible.
- **Prueba de extremo a extremo** con servidor temporal (`tests/backup_restore.rs` + `probar-bd.mjs`) que no toca la base real.

---

## 6. Qué NO pude verificar (resumen explícito)
1. El fallo original de `backup_restore` (no hay log; el mensaje citado no existe tal cual en el código).
2. Cualquier tiempo real: todas las cifras de 2.4 son **estimación** con supuestos de tamaño de fila míos, sin esquema por tabla ni hardware del cliente.
3. Si `pg_restore --list` detecta un `.dump` truncado en el cuerpo (suposición: no).
4. Comportamiento ante apagón/cierre forzado/antivirus/disco lleno (leí el manejo de errores, no lo ejecuté).
5. Android/pantalla real; la UI del banner solo leída, no vista.
6. Que `mirror_dir`/correo funcionen en el entorno del cliente.
