# Auditoría de preparación para producción — CashFlow POS

- **Fecha:** 2026-12-13
- **Rama / commit:** `recuperacion-ayer-v1` @ `cd723a6` (+ 21 archivos modificados sin commit)
- **Alcance:** repositorio completo (frontend React/TS, backend Rust/Tauri, migraciones PostgreSQL). La app móvil no está en este repo.
- **Método:** lectura de código, ejecución de pruebas/build/auditorías de dependencias. No se modificó código.

---

## Estado actualizado — 2026-12-21

> **Las secciones 1 a 4 de abajo son la foto del 2026-12-13 y se conservan como histórico.** Desde entonces cambió lo siguiente; para el estado vigente y lo que falta, ver `docs/AUDITORIA-CONSOLIDADA-2026-12-20.md`.

**Veredicto vigente:** ya no es «no apto por falta de login». Quedan pendientes de piloto (ver abajo), no de seguridad básica.

| Hallazgo del 2026-12-13 | Hoy |
|---|---|
| #1 Sin autenticación | ✅ Login Argon2id, sesión en el backend y control de comandos «denegado por defecto» (`modules/auth/gate.rs`). **No hay roles**: se decidió que el PC es solo del administrador. |
| #2 Venta sin caja abierta | ➖ No aplica: el PC ya no vende ni lleva caja. |
| #3 Jornadas sin autenticar | ✅ Firma Ed25519 por celular; se exige al activar Drive (migración 056). |
| #4 Sin logs | ✅ Logs en archivo con rotación y registro de pánicos. |
| #5 CSP y dependencias | ✅ CSP definida (aún con `style-src 'unsafe-inline'`). `npm audit`: 0 vulnerabilidades. `cargo audit`: sin vulnerabilidades, 4 avisos de crates sin mantenimiento. |
| #8 Sin CI | ✅ `.github/workflows/ci.yml` (tsc, vitest, build, clippy, pruebas con PostgreSQL). |
| #9 Backup depende de la app | ✅ Tarea programada de Windows (`--scheduled-backup`). |
| Migraciones sin reversa | 🟡 Mitigado: backup automático antes de migrar y restauración de prueba semanal. |

**Abierto:** pruebas de integración con PostgreSQL no ejecutables en el equipo de desarrollo (autenticación de `sqlx::test`); respaldo de las claves privadas (`docs/RESPALDO-CLAVES.md`); ensayo de la versión 0.1.4; sin roles ni supervisor (decisión consciente); el actor declarado por el cliente sigue aceptándose como respaldo en algunos módulos (ventas, deudas, calendario).

---

## 1. Veredicto

**NO APTO** para producción: no hay autenticación ni roles (cualquiera que abra la app puede vender, anular, dar descuentos o restaurar la base, y el "actor" lo declara el cliente), aunque el núcleo de ventas y dinero está bien construido.

---

## Comandos ejecutados

| Comando | Resultado |
|---|---|
| `vitest run` | ✅ 314/314 pruebas, 35 archivos |
| `tsc --noEmit` | ✅ sin errores |
| `vite build` | ✅ compila; chunk `workdayInvoicePdf` de 594 kB (supera el aviso de 500 kB) |
| `npm audit --omit=dev` | ❌ 3 vulnerabilidades: 2 altas (`react-router` ≤ 7.18.4, `dompurify`), 1 moderada |
| `cargo test` (pruebas sin BD) | ✅ 268 pasan |
| `cargo test` (pruebas con PostgreSQL) | ❌ fallan al conectar: `failed to connect to test database … error during authentication`. Es configuración del equipo (credenciales de `DATABASE_URL`), no del código. **Las 22 suites de integración no se pudieron verificar.** |
| `cargo clippy -- -D warnings`, `cargo audit` | ⏳ no terminaron durante la auditoría; sin resultado |
| CI | ❌ no existe `.github/` ni otro sistema de CI |

---

## 2. Tabla de calificaciones

| # | Dimensión | Peso | Nota (0–5) | Evidencia clave | Riesgo principal |
|---|---|---|---|---|---|
| 1 | Integridad de datos y dinero | 3 | **3** | Dinero en centavos `BIGINT` (`src-tauri/migrations/006_sales.sql:15-18`); venta en una transacción con `FOR UPDATE` ordenado (`src-tauri/src/modules/sales/repository.rs:113,187,401`); idempotencia con advisory lock + índice único + clave por intento en el frontend (`repository.rs:115-131`, `src/pages/Sales/Sales.tsx:544-550`, `migrations/015_sales_idempotency.sql`); una sola caja abierta forzada en BD (`migrations/005_cash.sql:24`); auditoría append-only. | Se puede vender **sin caja abierta** (`repository.rs:134`, consulta opcional; confirmado por la prueba `r05_venta_sin_turno_no_entra_en_informe`). Informes Z no inmutables (XZ-01). Pruebas de integración no ejecutadas. |
| 2 | Seguridad | 3 | **1** | `src-tauri/src/modules/audit/actor.rs:1`: "mientras no exista login". Búsqueda de `password\|login\|role\|permission` en `src-tauri/src`: sin autenticación ni roles. `src-tauri/tauri.conf.json:24`: `"csp": null`. `npm audit`: 2 altas. | Cualquier persona en el equipo anula ventas, da cortesías o restaura un backup; la auditoría no identifica a nadie realmente. |
| 3 | Resiliencia offline y sincronización | 3 | **2** | Importación de jornadas idempotente por `(device_id, export_id)` + SHA-256 del payload + advisory locks (`src-tauri/src/modules/sales/workday_import.rs:541-630`, `migrations/041_workday_import.sql`); valida que los totales cuadren (`workday_import.rs:831-910`). | App móvil **no está en este repo** (cola offline no verificable). El archivo no está firmado/autenticado y el precio unitario se toma del celular sin compararlo con el catálogo. |
| 4 | Respaldo y recuperación | 3 | **3** | Backups programados, retención, cifrado AES-256 por defecto (migraciones 030, 035), restauración con respaldo previo y recuperación al arrancar (`src-tauri/src/lib.rs:148`, `modules/backup/restore.rs`). | El programador solo corre con la app abierta; migraciones solo hacia adelante (0 `down`); sin rollback de versión; pruebas de restauración no ejecutadas. |
| 5 | Pruebas automatizadas | 2 | **2** | 314 JS + 268 Rust pasan; existen 22 suites de integración (ventas, caja, anulación, backup, jornadas…). | Sin CI; los flujos críticos de dinero no se verificaron en esta corrida. |
| 6 | Observabilidad | 2 | **2** | Logs solo a consola + buffer en memoria (`src-tauri/src/logging.rs:664-675`); en release no hay consola (`src-tauri/src/main.rs:2`, `windows_subsystem = "windows"`); sin archivo de log ni `panic::set_hook`. La tabla `audit_events` compensa en parte. | "No cuadró la caja del martes" solo se investiga con la tabla de auditoría, sin logs técnicos. |
| 7 | Manejo de errores | 2 | **3** | Solo 3 `unwrap`/`expect` fuera de pruebas (`lib.rs:455`, `modules/backup/crypto.rs:135`, `modules/inventory/barcode.rs:11`); 0 `panic!`/`todo!`; errores tipados con `AppError`. | Importación de jornadas devuelve `String` en vez de errores tipados; diálogos muestran "Detalle: {error}" técnico al usuario. |
| 8 | Despliegue y actualización | 2 | **1** | `docs/INSTALACION-EN-TIENDA.md`: `.env` y PostgreSQL a mano; el README reconoce que no hay instalador firmado, actualizador ni proceso de release; versión 0.1.0. | Cada tienda se instala y actualiza manualmente, sin forma de volver atrás. |
| 9 | UX operativa | 1 | **3** | Atajos F2/F4/F9, reintento de cobro seguro, aviso si falla la impresión pero la venta quedó (`Sales.tsx:530-565`). | Confirmaciones en solo 5 componentes; no probado en pantalla real. |
| 10 | UI | 1 | **2** | 333 atributos `aria-*`, 20 `@media`. | No se revisó visualmente (no verificable). |
| 11 | Rendimiento | 1 | **3** | 62 índices; `LIMIT/OFFSET` en los 10 repositorios; `work_mem` 32 MB (`src-tauri/src/db/connection.rs:27`). | Chunk de 594 kB del PDF; consultas no medidas con volumen real. |
| 12 | Escalabilidad | 1 | **2** | Pool de 10 conexiones (`db/connection.rs:23`); una sola caja abierta en todo el sistema (`migrations/005_cash.sql:24`). | No sirve para varias cajas ni varias sucursales. |
| 13 | Redundancia / disponibilidad | 1 | **2** | Un solo PostgreSQL, normalmente en el mismo PC. | Si se cae el PC o la base, la tienda deja de vender; solo quedan los respaldos. |
| 14 | Mantenibilidad y documentación | 1 | **3** | Módulos ordenados, README, `docs/RIESGOS_VENTAS.md` muy completo, solo 2 TODO. | Archivos de más de 1.300 líneas (`workday_import.rs`, `restore.rs`); comentarios con codificación dañada en `src-tauri/Cargo.toml`; sin CI. |

**Puntaje ponderado global:** (27 + 16 + 8 + 7) / 130 × 100 = **44,6 % → prototipo**

**Bloqueantes en rojo (A con nota < 3):**
- 2 · Seguridad (1)
- 3 · Resiliencia offline y sincronización (2)

Integridad (1) y Respaldo (4) quedan justo en 3, con la salvedad de que sus pruebas de integración no se pudieron ejecutar.

---

## 3. Hallazgos por severidad

### Crítico

1. **Sin autenticación ni roles**
   - `src-tauri/src/modules/audit/actor.rs:1`, `src-tauri/src/modules/sales/dto.rs` (`created_by`).
   - **Qué pasa:** el actor de cada operación lo escribe el frontend; el backend no valida identidad ni permisos.
   - **Escenario:** un cajero anula una venta en efectivo ya cobrada, escribe "Ana" como actor y se queda con el dinero; la auditoría culpa a Ana.
   - **Corrección:** login con contraseña hasheada (argon2 ya está en dependencias); el actor sale de la sesión en el backend y cada comando valida el rol.

### Alto

2. **Se puede vender sin caja abierta**
   - `src-tauri/src/modules/sales/repository.rs:134`.
   - **Escenario:** se cierra el turno, se siguen haciendo ventas en efectivo y esas ventas no aparecen en ningún informe X/Z; hay dinero en el cajón que nadie cuadra.
   - **Corrección:** rechazar ventas en efectivo (o todas, según la política del negocio) si no hay turno abierto.

3. **Jornadas del celular sin autenticar**
   - `src-tauri/src/modules/sales/workday_import.rs:541`.
   - **Escenario:** alguien edita el JSON exportado, baja los precios y lo importa; las ventas entran cuadradas con precios falsos.
   - **Corrección:** firmar el archivo con una clave por dispositivo y avisar cuando el precio sea distinto al del catálogo.

4. **Sin logs en la versión final**
   - `src-tauri/src/logging.rs:664`, `src-tauri/src/main.rs:2`.
   - **Escenario:** la app se cierra de golpe en la tienda y no queda ningún rastro.
   - **Corrección:** `tracing-appender` con archivo rotativo en `%APPDATA%` y `panic::set_hook` que lo registre.

5. **Sin CSP y con dependencias vulnerables**
   - `src-tauri/tauri.conf.json:24`, `npm audit`.
   - **Escenario:** un XSS en la interfaz tendría acceso completo a los comandos de Tauri, incluido restaurar la base.
   - **Corrección:** definir una CSP estricta y correr `npm audit fix`.

### Medio

6. **Descuentos, cortesías y anulaciones sin supervisor** (`docs/RIESGOS_VENTAS.md`, A5-02 y F1-01).
   - **Corrección:** PIN de supervisor y registro de quién autorizó.
7. **Informes Z modificables** (`docs/RIESGOS_VENTAS.md`, XZ-01).
   - **Corrección:** trigger que bloquee `UPDATE`/`DELETE` sobre los informes Z.
8. **Sin CI:** las pruebas de integración pueden romperse sin que nadie lo note.
   - **Corrección:** GitHub Actions con un servicio PostgreSQL que corra `cargo test` y `vitest`.
9. **El backup programado depende de que la app esté abierta.**
   - **Escenario:** si la cierran a las 6 pm y el backup es a las 11 pm, no se hace; existe recuperación (`catchup`), pero solo al volver a abrir.
   - **Corrección:** tarea programada de Windows o servicio independiente.

### Bajo

10. **La importación de Excel convierte precios con `f64`** (`src-tauri/src/modules/inventory/import.rs:95`). Redondea, así que el riesgo es mínimo.

---

## 4. Plan para llegar a producción

| # | Tarea | Dimensión | Esfuerzo | Nota esperada |
|---|---|---|---|---|
| 1 | Login, sesión en el backend y roles (cajero/supervisor/admin) validados en cada comando | 2, 1 | L | Seguridad 1→3, Integridad 3→4 |
| 2 | CSP estricta y `npm audit fix` | 2 | S | Seguridad +0,5 |
| 3 | Rechazar ventas sin turno abierto | 1 | S | Integridad →4 |
| 4 | Firma de jornadas y validación de precio contra el catálogo; auditar la app móvil (cola, reinicio, batería) | 3 | M–L | Offline 2→3–4 |
| 5 | Arreglar `DATABASE_URL` de pruebas y montar CI con PostgreSQL | 5 | M | Pruebas 2→4 |
| 6 | Logs en archivo rotativo y hook de pánicos | 6 | S | Observabilidad 2→3 |
| 7 | Backup fuera de la app y procedimiento de restauración probado y documentado | 4 | M | Respaldo 3→4 |
| 8 | Instalador firmado, actualizador de Tauri y configuración guiada (sin `.env` a mano) | 8 | L | Despliegue 1→3 |
| 9 | PIN de supervisor e informes Z inmutables | 1, 2 | M | Integridad 4→4,5 |

El detalle por etapas, con el puntaje esperado al cerrar cada una, está en la sección 5.

---

## 5. Hoja de ruta por etapas

Cada etapa se cierra solo cuando cumple su **criterio de salida**. El puntaje se recalcula con la misma fórmula de la sección 2 (punto de partida: 58/130 = 44,6 %).

### Etapa 0 — Base de verificación

**Objetivo:** poder confiar en las pruebas antes de tocar nada más.

| Tarea | Hallazgo | Esfuerzo |
|---|---|---|
| Corregir las credenciales de PostgreSQL de pruebas y correr toda la suite de integración | — | S |
| Terminar `cargo clippy -- -D warnings` y `cargo audit` y corregir lo que salga | — | S |
| CI (GitHub Actions) con servicio PostgreSQL: `cargo test`, `clippy`, `vitest`, `tsc` | #8 | M |
| `npm audit fix` (react-router, dompurify) | #5 | S |
| CSP estricta en `tauri.conf.json` | #5 | S |

**Criterio de salida:** CI en verde en cada push, con las 22 suites de integración ejecutándose; `npm audit` sin vulnerabilidades altas.
**Notas:** Pruebas 2→3. **Puntaje:** 60/130 ≈ **46 %**.

### Etapa 1 — Identidad y control del dinero *(bloqueante)*

**Objetivo:** que cada peso tenga un responsable autenticado.

| Tarea | Hallazgo | Esfuerzo |
|---|---|---|
| Usuarios con contraseña hasheada (argon2), login y sesión en el backend | #1 | L |
| Roles cajero / supervisor / admin validados en cada comando Tauri | #1 | M |
| El actor de auditoría sale de la sesión; eliminar `created_by` declarado por el cliente | #1 | S |
| Rechazar ventas sin turno de caja abierto | #2 | S |
| PIN de supervisor para descuentos, cortesías, anulaciones y devoluciones | #6 | M |
| Informes Z inmutables (trigger que bloquee `UPDATE`/`DELETE`) | #7 | S |

**Criterio de salida:** ningún comando que mueva dinero o inventario funciona sin sesión; hay pruebas de integración de "rol sin permiso → rechazado".

> **Alcance ajustado (2026-12-13):** en la versión de rutas comerciales el PC solo supervisa; las ventas llegan de las jornadas del celular. No hay caja ni roles, así que quedan **fuera de alcance** las tareas de turno obligatorio, PIN de supervisor e informes Z. La etapa 1 se reduce a identidad:
>
> - ✅ Tabla `app_users` con contraseñas Argon2id (`migrations/043_app_users.sql`), sin usuario por defecto.
> - ✅ Pantalla de configuración inicial (primer administrador) y login (`src/components/auth/AuthGate.tsx`).
> - ✅ Control central en el backend: todo comando exige sesión salvo una lista corta de públicos; un comando nuevo queda protegido por defecto (`src-tauri/src/modules/auth/gate.rs`, conectado en `lib.rs`).
> - ✅ Restaurar un backup sin sesión solo se permite mientras no existe ningún usuario.
> - ✅ El actor de auditoría y las columnas `created_by`/`voided_by` salen de la sesión; el nombre enviado por el frontend se ignora (`modules/audit/actor.rs`). Se quitó el campo «Operador» de Ajustes.
> - ✅ Bloqueo de 5 minutos tras 5 intentos fallidos; login, logout, altas, bajas y cambios de contraseña quedan en la auditoría (módulo `auth`).
> - ✅ Ajustes → Usuarios: crear, desactivar/reactivar, restablecer contraseña de otro y cambiar la propia.
> - ⏳ Pendiente: `tests/auth_integration.rs` está escrito y compila, pero no se ejecutó (mismas credenciales de PostgreSQL de la etapa 0). Sin recuperación si se olvida la contraseña del único usuario. Sin cierre de sesión por inactividad.
**Notas:** Seguridad 1→3, Integridad 3→4. **Puntaje:** 69/130 ≈ **53 %**. Queda un bloqueante (Offline).

### Etapa 2 — Sincronización con el celular *(bloqueante)*

**Objetivo:** que las ventas de ruta no se pierdan, no se dupliquen y no se puedan falsificar.

| Tarea | Hallazgo | Esfuerzo |
|---|---|---|
| Firmar el archivo de jornada con una clave por dispositivo y verificarla al importar | #3 | M |
| Comparar el precio de cada línea con el catálogo enviado y marcar o rechazar diferencias | #3 | S |
| Auditar la app móvil: cola persistente, IDs generados en el cliente, cierre forzado, batería, reinicio | — | M |
| Pruebas de la importación: archivo repetido, alterado, parcial o con versión vieja | — | S |

**Criterio de salida:** un archivo alterado se rechaza; un reinicio del celular a mitad de una venta no la pierde ni la duplica (probado en un dispositivo real).
**Notas:** Offline 2→3. **Puntaje:** 72/130 ≈ **55 %**. **Sin bloqueantes → beta interna.**

> **Avance (2026-12-13), lado del PC:**
>
> - ✅ Verificación de jornadas firmadas con Ed25519 sobre el texto exacto del archivo (`src-tauri/src/modules/sales/workday_signature.rs`). Un archivo modificado después de firmar se rechaza.
> - ✅ Celulares vinculados por huella, con revocación y auditoría (`workday_devices.rs`, `migrations/044_workday_signing.sql`). Una firma de otra clave para el mismo `device_id` se rechaza.
> - ✅ Política «Exigir firma»: apagada por defecto mientras el celular no firme; las jornadas sin firma quedan marcadas como tales.
> - ✅ Precios revisados contra el inventario que se envió a ese celular (`snapshot_id` / `catalog_snapshot_id`) o, si falta, contra el catálogo actual. Las diferencias se muestran al recibir la jornada y quedan en la auditoría de cada venta, junto con quién la importó.
> - ✅ Contrato para la app del celular: `docs/FIRMA-JORNADAS.md`. Pruebas que lo fijan: `src-tauri/tests/workday_signing_integration.rs` (compila; no ejecutada por las credenciales de PostgreSQL).
> - ⏳ Pendiente en la app del celular (otra línea, `vmobile-rutas-comerciales`): generar y guardar la clave, firmar la exportación, mostrar la huella y devolver `catalog_snapshot_id`. Pendiente también la auditoría de su cola offline (cierre forzado, batería, reinicio) en un dispositivo real.
> - La nota de Offline solo sube a 3 cuando el celular firme y se active «Exigir firma».

### Etapa 3 — Operación y soporte

**Objetivo:** poder diagnosticar y recuperar una tienda sin estar ahí.

| Tarea | Hallazgo | Esfuerzo |
|---|---|---|
| Logs en archivo rotativo en `%APPDATA%` (`tracing-appender`) y `panic::set_hook` | #4 | S |
| Correlación en logs por venta, turno y usuario | #4 | S |
| Backup programado fuera de la app (tarea de Windows o servicio) | #9 | M |
| Procedimiento de restauración documentado y ensayado sobre una copia real | — | S |
| Errores tipados en la importación de jornadas; mensajes al usuario sin detalle técnico | — | S |
| Pruebas de login/roles y de restauración en CI | — | S |

**Criterio de salida:** con solo los logs y la auditoría se puede reconstruir un cuadre de caja de un día pasado; la restauración se ensayó y quedó documentada.
**Notas:** Observabilidad 2→3, Respaldo 3→4, Errores 3→4, Pruebas 3→4. **Puntaje:** 81/130 ≈ **62 %**.

> **Avance (2026-12-13):**
>
> - ✅ Logs en archivo `%LOCALAPPDATA%\CashFlow\logs`, uno por día, 14 días, con registro de pánicos (traído de `etapa1-produccion`, commit `57d5da6`).
> - ✅ Inicio, cierre y fallos de sesión quedan en el log con el usuario, para cruzar el log técnico con la auditoría.
> - ✅ Backup con la app cerrada: tarea programada de Windows que abre el programa con `--scheduled-backup` cada hora y decide con la misma regla que la app (`modules/backup/task.rs`, `scheduler::run_if_due`). Se activa desde Ajustes y queda en la auditoría. Probado en este equipo: el modo sin ventana arranca, conecta, decide y escribe en el log.
> - ✅ Un solo backup a la vez entre procesos: bloqueo de PostgreSQL compartido por la app y la tarea.
> - ✅ Recuperación de un `.dump.enc` sin la app: `--decrypt-backup` con la contraseña por variable de entorno; ensayo automático en `tests/decrypt_backup_cli.rs` (pasa sin base de datos).
> - ✅ Procedimiento de respaldo, restauración y ensayo mensual: `docs/RESTAURACION.md`.
> - ✅ Errores tipados en la importación de jornadas (`WorkdayImportError`): el usuario ve un mensaje claro con un código (`JOR-ARCHIVO`, `JOR-VERSION`, `JOR-FIRMA`, `JOR-DUPLICADA`, `JOR-BD`, `JOR-INTERNO`) y el detalle técnico va al log con el mismo código. Las ventas rechazadas por formato ya no muestran el error de serde. Cada importación deja en el log export_id, celular y conteos.
> - ✅ CI traído de `etapa1-produccion` (frontend: tsc, vitest, build, npm audit; backend: clippy `-D warnings` y pruebas contra PostgreSQL 18), con las dependencias npm actualizadas (`npm audit`: 0 vulnerabilidades) y la corrección de mayúsculas en imports de CSS.
> - ✅ Paso *Pruebas críticas* en CI: inicio de sesión, restauración de punta a punta (`tests/backup_restore.rs`, nueva: respaldo → cambios → restauración → verificación y auditoría), descifrado manual y firma/importación de jornadas. `backup_restore.rs`, `backup_service.rs` y `backup_retention.rs` estaban vacíos; el primero ya tiene contenido.
> - ✅ CI en verde en GitHub (commit `fa7a136`): frontend y backend, incluidas las pruebas críticas con PostgreSQL 18. El primer intento falló en clippy por dos funciones que solo usa Windows; corregido.
> - ⏳ Pendiente: ensayo real de restauración sobre una copia de producción; activar la tarea programada en un equipo de tienda. Los archivos vacíos `backup_service.rs` y `backup_retention.rs` se borraron: la retención tiene 8 pruebas en `modules/backup/retention.rs` y el servicio queda cubierto por el ensayo de punta a punta.

### Etapa 4 — Entrega e instalación

**Objetivo:** instalar y actualizar una tienda sin intervención técnica.

| Tarea | Hallazgo | Esfuerzo |
|---|---|---|
| Instalador firmado (certificado de código) | — | M |
| Actualizador de Tauri con canal estable y posibilidad de volver a la versión anterior | — | M |
| Asistente de primera configuración (conexión a PostgreSQL, licencia) en vez del `.env` manual | — | M |
| Versionado semántico, changelog y build de release desde CI | — | S |

**Criterio de salida:** una instalación limpia y una actualización se hacen sin abrir archivos de configuración; existe un rollback probado.
**Notas:** Despliegue 1→3. **Puntaje:** 85/130 ≈ **65 %**.

> **Avance (2026-12-13):**
>
> - ✅ Asistente de conexión (`src-tauri/src/db/setup.rs`, `DbSetupGate`): sin `.env` o con PostgreSQL caído, la app no se cierra; pide los datos, los prueba, crea la base si falta, guarda el `.env` y se reinicia. El motivo se explica sin jerga (servicio detenido, contraseña, base inexistente, `pg_hba`). Solo funciona sin base configurada: con la app operando, el control de comandos lo bloquea. Probado arrancando con un puerto sin servidor: la app queda abierta en modo de configuración.
> - ✅ Actualizador firmado (`tauri-plugin-updater`) con **canal propio** `rutas-pc-estable`: la otra línea del producto usa `releases/latest` del mismo repositorio; esta usa etiquetas `rutas-pc-v*` publicadas como prerelease y una promoción explícita. Aviso al iniciar sesión y Ajustes → Actualizaciones, con backup previo.
> - ✅ Flujo de publicación `.github/workflows/release-rutas-pc.yml` (borrador + promoción), `scripts/bump-version.mjs`, comprobación de versión en CI, `CHANGELOG.md` y `docs/PUBLICAR_VERSION.md` con el procedimiento para volver atrás.
> - ✅ Seguridad (pendientes de la etapa 1): CSP activada (traída de `etapa1-produccion`, con `frame-src blob:` para la vista previa del PDF de pedidos); recuperación de acceso desde el equipo (`--recover-access`, auditada como `recuperacion-local`, prueba `tests/recover_access_integration.rs`); cierre de sesión tras 30 minutos sin actividad.
> - ⏳ Pendiente: certificado de firma de código de Windows (compra); secretos `TAURI_SIGNING_PRIVATE_KEY*` en GitHub (si la otra línea ya los cargó, sirven: es la misma clave); primera publicación real y **ensayo del rollback** (instalar → actualizar → volver con el backup).

### Etapa 5 — Piloto controlado y pulido

**Objetivo:** validar con un cliente real y subir las notas que solo se ganan en uso real.

| Tarea | Dimensión | Esfuerzo |
|---|---|---|
| Piloto con un cliente, 10 h/día, con cuadre diario revisado | 1, 3, 9 | L |
| Revisión de UX/UI en pantalla táctil y celular; confirmaciones en acciones destructivas | 9, 10 | M |
| Dividir el chunk de PDF (594 kB) y medir consultas con volumen real | 11 | S |
| Varias cajas abiertas a la vez, si el negocio lo necesita | 12 | L |
| Copia remota de respaldos o réplica de PostgreSQL | 13 | M |
| Partir `workday_import.rs` y `restore.rs`; arreglar la codificación de `Cargo.toml` | 14 | S |

**Criterio de salida:** un mes de piloto sin descuadres atribuibles al sistema.

> **Avance (2026-12-13), lo que no necesita la tienda:**
>
> - ✅ El bloque del PDF de facturas pasó de 594 kB a 60 kB: el peso era el logo PNG de 442 kB incrustado; la factura usa una copia JPEG de 450 px (41 kB) y jsPDF se carga solo al generar un PDF. Ya no hay bloques de más de 500 kB.
> - ✅ `workday_import.rs` y `restore.rs` divididos en carpetas (flujo, esquema, errores, foto de inventario; restauración y bases temporales). Comentarios de `Cargo.toml` con la codificación reparada.
> - ✅ Copia fuera del equipo: cada backup se copia a una segunda carpeta (OneDrive/Google Drive sincronizado, USB o red), verificada con SHA-256 y con las 10 más recientes; el estado de la última copia se ve en Ajustes. No depende del tamaño del adjunto de correo.
> - ⏳ Piloto, revisión en pantalla táctil, medición con volumen real y varias cajas: requieren la tienda o una decisión de negocio.
**Notas:** UX, UI, Rendimiento, Mantenibilidad, Escalabilidad y Redundancia +1 cada una; Offline 3→4. **Puntaje:** 94/130 ≈ **72 % → piloto controlado.**

### Resumen

| Etapa | Foco | Puntaje al cerrar | Estado |
|---|---|---|---|
| Hoy | — | 44,6 % | Prototipo, 2 bloqueantes |
| 0 | Base de verificación | ~46 % | Prototipo |
| 1 | Identidad y dinero | ~53 % | Beta interna con 1 bloqueante |
| 2 | Sincronización móvil | ~55 % | **Beta interna, sin bloqueantes** |
| 3 | Operación y soporte | ~62 % | Beta interna |
| 4 | Entrega e instalación | ~65 % | Listo para empezar piloto |
| 5 | Piloto y pulido | ~72 % | **Piloto controlado** |

Llegar a **≥ 85 % (producción)** exige notas 4–5 que solo se obtienen con evidencia de uso real: el resultado del piloto, monitoreo en tiendas y restauraciones ensayadas. Conviene repetir esta auditoría al cerrar cada etapa.

---

## 6. Lo que no se pudo verificar

- **22 suites de integración y 5 pruebas unitarias que usan PostgreSQL:** hay que corregir las credenciales de PostgreSQL en el `.env` que usan las pruebas y volver a correr `cargo test`.
- **`cargo clippy -- -D warnings` y `cargo audit`:** no terminaron durante la auditoría.
- **App móvil** (cola offline, cierre forzado, batería, reinicio): no está en este repo; se necesita su código o un dispositivo.
- **UI/UX en uso real y rendimiento con volumen:** se necesita ejecutar la app con datos de prueba.
