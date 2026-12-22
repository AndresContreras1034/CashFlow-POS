# Auditoría de preparación para producción — CashFlow POS

> **DOCUMENTO HISTÓRICO — foto del 2026-12-13.** Describe la rama `vmobile-rutas-comerciales-` antes de quitar el cierre manual de jornada, el selector de carpetas y la caja heredada del escritorio. Ya no es el estado actual: se reemplaza por `PENDIENTES.md` y por `..\BACKLOG-VIVO-2026-12-21.md`. Sus hallazgos se conservan solo como referencia.

- **Fecha:** 2026-12-13
- **Rama auditada:** `vmobile-rutas-comerciales-` (commit `3c53548`)
- **Alcance:** backend Rust/Tauri (PostgreSQL), frontend React/TypeScript y app Android (SQLite, rutas comerciales).
- **Método:** revisión estática del código con evidencia `archivo:línea` y ejecución de las verificaciones disponibles sin base de datos.

> **Estado actual (después de las 4 etapas y la revisión de código):** 92 / 130 = **71 %**,
> **sin bloqueantes**. Apto para un **piloto controlado** cuando pasen las pruebas manuales
> de la sección 12. Las secciones 1 a 6 son la foto inicial (rama `vmobile-rutas-comerciales-`)
> y se conservan como punto de partida; el avance está en las secciones 7 a 11.

## Escala

| Nota | Significado |
|---|---|
| 0 | No existe |
| 1 | Existe de forma accidental o parcial; falla en casos comunes |
| 2 | Cubre el camino feliz; sin pruebas ni manejo de fallos |
| 3 | Funciona y tiene pruebas básicas; huecos conocidos en casos borde |
| 4 | Sólido, probado, con manejo de fallos; detalles menores pendientes |
| 5 | Nivel producción: probado, observable, documentado y verificado en condiciones reales |

Pesos: bloqueantes x3, operación x2, experiencia x1, crecimiento x1. Una nota menor de 3 en un bloqueante significa **NO APTO**.

---

## 1. Veredicto

**NO APTO para producción.**

El núcleo de ventas, caja y backups tiene nivel profesional, pero hay dos bloqueantes: no existe control de acceso y la parte móvil todavía es un prototipo. Además, no hay forma de instalar, actualizar ni diagnosticar el sistema en la tienda sin un técnico presente.

## 2. Calificaciones

| # | Dimensión | Peso | Nota | Evidencia clave | Riesgo principal |
|---|---|---|---|---|---|
| 1 | Integridad de datos y dinero | x3 | **4** | Dinero en centavos `BIGINT` con `CHECK >= 0` (`migrations/006_sales.sql:15-35`); bloqueos ordenados `FOR UPDATE` (`src-tauri/src/modules/sales/repository.rs:186`); idempotencia con índice único (`migrations/015_sales_idempotency.sql`); auditoría que solo permite agregar, aplicada con triggers (`migrations/012_audit.sql:83`) | El "quién" de la auditoría lo escribe el usuario a mano (`src-tauri/src/modules/audit/actor.rs:1`) |
| 2 | Seguridad | x3 | **2** 🔴 | `src-tauri/src/middleware/auth.rs` está vacío (0 líneas); no hay usuarios ni roles; el operador se guarda en `localStorage` (`src/utils/preferences.ts:4`); `"csp": null` en `src-tauri/tauri.conf.json` | Un cajero puede anular ventas, restaurar backups o cambiar impuestos sin dejar rastro real |
| 3 | Offline y sincronización (rutas) | x3 | **2** 🔴 | Lo bueno: importación idempotente con SHA-256 y bloqueo consultivo (`src-tauri/src/modules/sales/workday_import.rs:536`). Lo débil: en el móvil la venta se guarda sin transacción y el id se obtiene con `SELECT MAX(id)` (`src/db/mobileDb.ts:294-298`); el esquema solo se crea con `CREATE IF NOT EXISTS`, sin migraciones; el README lo declara "mock" | Si se pierde o se daña el celular, se pierden las ventas que no se enviaron. Una actualización futura del esquema móvil no tiene cómo migrar los datos |
| 4 | Respaldo y recuperación | x3 | **4** | Backups programados, cifrados con AES-256 y con SHA-256; backup previo a cada restauración; restauración verificada en una base temporal; pruebas de rollback (`NOTAS_FIXES.md`) | Las migraciones solo van hacia adelante y no hay forma de volver a la versión anterior de la app |
| 5 | Pruebas automatizadas | x2 | **3** | Frontend: 37 archivos, **318/318 pruebas pasando**; `tsc --noEmit` sin errores. Backend: unas 460 pruebas en Rust (22 archivos de integración), aún sin ejecutar en esta auditoría | **No hay CI** (`.github/` no existe) |
| 6 | Observabilidad | x2 | **2** | Los logs van a la consola y a un buffer en memoria (`src-tauri/src/logging.rs`), pero en la versión de producción no hay consola (`src-tauri/src/main.rs:2`); no se escriben logs en archivo ni se capturan los panics | Ante "no me cuadró la caja", en producción no hay registros técnicos que revisar |
| 7 | Manejo de errores | x2 | **4** | Solo 4 `unwrap`/`expect` fuera de las pruebas; errores tipados con mensajes claros en español (`src-tauri/src/modules/sales/service.rs:25-85`) | Algunos módulos devuelven errores como `String` sin estructura |
| 8 | Despliegue y actualización | x2 | **1** 🔴 | La instalación pide instalar PostgreSQL a mano y crear el `.env` a mano (`docs/INSTALACION-EN-TIENDA.md`); no hay instalador firmado ni actualizador; versión `0.1.0`; `authors = ["you"]` en `Cargo.toml` | Cada instalación y cada actualización requieren un técnico en sitio |
| 9 | UX operativa | x1 | **3** | Tutorial guiado, capacitación, la idempotencia de la venta llega hasta la UI (`src/pages/Sales/Sales.tsx:602`) | Solo 4 diálogos de confirmación en todo el frontend |
| 10 | UI | x1 | **2** | 286 atributos `aria-` | No verificada visualmente |
| 11 | Rendimiento | x1 | **3** | 52 índices, paginación, carga diferida en reportes | Nada medido con datos de un año |
| 12 | Escalabilidad | x1 | **3** | Pool de 10 conexiones con timeout de 5 s (`src-tauri/src/db/connection.rs:23-25`) | Diseño de una tienda por base de datos; no contempla varias sucursales |
| 13 | Redundancia | x1 | **2** | El PC de la tienda es el único punto de falla; los backups lo atenúan | Si el equipo se daña, la tienda no puede operar hasta restaurar |
| 14 | Mantenibilidad | x1 | **4** | Buena documentación (README, decisiones, riesgos), solo 2 TODO/FIXME, arquitectura modular | Archivos de más de 1.100 líneas (`Sales.tsx`, `Settings.tsx`); texto con caracteres dañados en `src-tauri/Cargo.toml` |

### Puntaje

- **Puntaje ponderado global:** 73 / 130 = **56 %, nivel de beta interna**.
- **Solo Retail de escritorio** (sin la dimensión 3): 67 / 115 = **58 %**.
- **Bloqueantes en rojo:** Seguridad (2) y Offline móvil (2). Despliegue (1) no está entre los bloqueantes formales, pero en la práctica también impide la entrega.

| Rango | Nivel |
|---|---|
| ≥ 85 % y sin bloqueantes | Listo para producción |
| 70–84 % | Piloto controlado con un cliente |
| 50–69 % | Beta interna |
| < 50 % | Prototipo |

## 3. Hallazgos por severidad

### Crítico
- **No hay autenticación ni roles.** `src-tauri/src/middleware/auth.rs` está vacío. Cualquiera puede anular ventas, restaurar backups o tocar la configuración, y la auditoría registra un nombre que cualquiera puede escribir (`src-tauri/src/modules/audit/actor.rs`, `src/utils/preferences.ts:4`).
  *Corrección:* usuarios con PIN, roles (cajero/supervisor/admin) validados en los comandos de Rust, y que el actor de la auditoría salga de la sesión y no del cliente.

### Alto
- **No hay logs en producción.** El build de release no tiene consola (`src-tauri/src/main.rs:2`) y los logs solo viven en memoria.
  *Corrección:* agregar `tracing-appender` con rotación diaria en `%LOCALAPPDATA%` y un `std::panic::set_hook` que escriba en ese archivo.
- **La instalación es manual.** Hay que instalar PostgreSQL y escribir el `.env` a mano (`docs/INSTALACION-EN-TIENDA.md`).
  *Corrección:* un asistente de primer arranque que pida los datos de conexión y guarde la credencial en el keyring (ya se usa para backups), más `tauri-plugin-updater` con builds firmados.
- **El móvil guarda ventas sin transacción** y obtiene el id con `MAX(id)` (`src/db/mobileDb.ts:294-298`).
  *Corrección:* `INSERT ... RETURNING id` o `last_insert_rowid()` dentro de una transacción, y una tabla `schema_version` con migraciones.
- **No hay respaldo de las ventas del celular** que aún no se enviaron.
  *Corrección:* exportación automática periódica o sincronización cuando haya conexión.

### Medio
- **Dependencias del frontend con vulnerabilidades conocidas:** `npm audit` reporta 2 altas y 1 moderada en `react-router`/`react-router-dom` y `dompurify`.
  *Corrección:* `npm audit fix` y volver a correr las pruebas.
- **CSP desactivado** (`src-tauri/tauri.conf.json`: `"csp": null`).
  *Corrección:* definir una CSP restrictiva.
- **No hay CI.** Las pruebas solo corren si alguien se acuerda de correrlas.
  *Corrección:* GitHub Actions con un servicio de PostgreSQL para las pruebas de integración.
- ~~**Privacidad de la IA.**~~ *Revisado en la etapa 1: no era un hallazgo.* El asesor viene apagado por defecto (`migrations/038_ai_advice_daily.sql:19`), hay que activarlo a mano, DeepSeek solo recibe cifras agregadas y alias, la pantalla de ajustes lo explica (`src/components/settings/AiAdvisorSettings.tsx`) y hay una prueba que impide que se filtren nombres reales (`src-tauri/src/modules/reports/insights/context.rs:93`).

### Bajo
- El usuario de la app es dueño de la base (`docs/INSTALACION-EN-TIENDA.md`) y podría desactivar los triggers de auditoría.
  *Corrección:* separar un rol para migraciones y otro para la operación diaria.

## 4. Plan para llegar a producción

| Orden | Tarea | Dimensión | Esfuerzo | Nota esperada |
|---|---|---|---|---|
| 1 | Usuarios + PIN + roles en el backend, actor de auditoría tomado de la sesión | Seguridad | L | 2 → 4 |
| 2 | Logs en archivo con rotación + captura de panics + botón "exportar diagnóstico" | Observabilidad | S | 2 → 4 |
| 3 | Asistente de primera configuración + credencial en keyring | Despliegue | M | 1 → 3 |
| 4 | Instalador firmado + actualizador automático | Despliegue | M | 3 → 4 |
| 5 | CI con pruebas de integración | Pruebas | S | 3 → 4 |
| 6 | CSP (el consentimiento para la IA ya existía) | Seguridad | S | (refuerza el punto 1) |
| 7 | Móvil: transacciones, `RETURNING`, migraciones versionadas | Offline | M | 2 → 3 |
| 8 | Móvil: respaldo o sincronización automática de ventas pendientes | Offline | L | 3 → 4 |
| 9 | Prueba de carga con datos de un año | Rendimiento | S | 3 → 4 |

Con los puntos 1 a 6 hechos, **Retail de escritorio pasa a aproximadamente 75 %, que equivale a un piloto controlado con un cliente.** Rutas comerciales necesita además los puntos 7 y 8.

## 5. Lo que no se pudo verificar

- **Pruebas de integración de Rust:** necesitan `DATABASE_URL` con permiso `CREATEDB`. Para ejecutarlas: `cd src-tauri && cargo test`.
- **`cargo audit`:** no está instalado, así que no se revisaron las dependencias de Rust.
- **La UI en pantalla** y el comportamiento con la impresora térmica real.
- **Rendimiento** con volumen real de datos.

## 6. Resultados de ejecución

| Verificación | Resultado |
|---|---|
| `npx tsc --noEmit` | ✅ Sin errores |
| `npx vitest run` | ✅ 37 archivos, 318/318 pruebas |
| `cargo clippy --all-targets` | ⚠️ 11 advertencias de estilo (corregidas en la etapa 1) |
| `cargo test --lib --bins` | ✅ 270 pasan; 5 fallan solo por falta de `DATABASE_URL` (son `#[sqlx::test]`) |
| `cargo test` (integración) | ⛔ No ejecutado: requiere base de datos |
| `npm audit --omit=dev` | ⚠️ 3 vulnerabilidades (2 altas, 1 moderada) en `react-router`/`react-router-dom` y `dompurify`; se corrigen con `npm audit fix` |

---

## 7. Avance — Etapa 1 (rama `etapa1-produccion`)

| Punto | Commit | Resultado |
|---|---|---|
| Vulnerabilidades npm | `574e60d` | `npm audit`: 0 vulnerabilidades (antes 10: 3 de producción y 7 de herramientas de build) |
| Logs en archivo + pánicos | `57d5da6` | `%LOCALAPPDATA%\CashFlow\logs\cashflow.AAAA-MM-DD.log`, 14 días, credenciales redactadas; 3 pruebas nuevas |
| CSP | `d29959d` | Política restrictiva en producción y una más permisiva para desarrollo. **Falta probarla en la app** |
| Consentimiento IA | — | Ya existía; el hallazgo se retiró |
| CI | `d223444` | `.github/workflows/ci.yml`; clippy con `-D warnings` pasa con 0 advertencias. **Falta la primera ejecución en GitHub** |

Verificación local después de la etapa: `tsc` ✅, vitest 318/318 ✅, `vite build` ✅, clippy `-D warnings` ✅, `cargo test --lib --bins` 270 ✅ (5 requieren base de datos).

### Notas actualizadas

| # | Dimensión | Antes | Después |
|---|---|---|---|
| 2 | Seguridad | 2 | 2 (la CSP ayuda, pero sigue sin control de acceso) |
| 5 | Pruebas automatizadas | 3 | 4 (en cuanto la CI corra en verde) |
| 6 | Observabilidad | 2 | 3 (falta "exportar diagnóstico", previsto para la etapa 3) |

**Puntaje ponderado: 77 / 130 = 59 %** (antes 56 %). Los bloqueantes no cambian: seguridad y offline móvil.

### Hallazgos que dejó la primera ejecución de la CI

La CI corrió por primera vez todas las pruebas de integración contra PostgreSQL 18 en Linux y encontró tres problemas que no se veían en Windows:

| Problema | Tipo | Corrección |
|---|---|---|
| `vite build` fallaba en Linux por dos imports de CSS con mayúsculas distintas a las del archivo | Real: rompía cualquier build fuera de Windows | `889db2f` |
| `debt_today()` sin respaldo ante una zona horaria inválida (desde la migración 039): una zona dañada dejaba sin funcionar todo el módulo de deudas | Regresión real | `4d2c15d`, migración 041: la base rechaza zonas inválidas y corrige las existentes |
| `r08` (cierre de caja simultáneo con una venta) esperaba la regla vieja de turno obligatorio | Prueba desactualizada tras `a617670` | `4d2c15d`; `DECISIONES_VENTAS.md` (M3) actualizado |

---

## 8. Avance — Etapa 2: usuarios, roles y auditoría real (rama `etapa2-usuarios`)

Detalle de las decisiones en `docs/USUARIOS_Y_PERMISOS.md`.

| Punto | Resultado |
|---|---|
| Usuarios con PIN | PIN de 4 a 8 dígitos con Argon2id; rechaza PIN triviales; bloqueo de 5 min tras 5 fallos; todo intento fallido queda auditado |
| Roles | Cajero < supervisor < administrador |
| Permisos en el backend | Tabla central `modules/auth/permissions.rs` aplicada antes de ejecutar cada uno de los 174 comandos; un comando sin regla queda solo para administradores; una prueba exige regla explícita para todos |
| Autorización de supervisor | PIN del supervisor, un solo uso, ligada al comando, vence en 60 s, auditada (quién autorizó a quién) |
| Actor de auditoría | Sale de la sesión en los 42 puntos donde antes lo mandaba el cliente |
| Frontend | Primer administrador o restauración de backup al arrancar, entrada con PIN, cierre por inactividad (15 min), menú y rutas por rol, Ajustes → Usuarios |
| Pruebas | 19 unitarias + 9 de integración en Rust; 11 en el frontend |

Verificación local: `tsc` ✅, vitest 329/329 ✅, clippy `-D warnings` ✅, `cargo test --lib` 289 ✅ (5 requieren base de datos). **Falta probarla a mano en la app.**

### Notas actualizadas

| # | Dimensión | Antes | Después |
|---|---|---|---|
| 1 | Integridad de datos y dinero | 4 | 4 (el actor ya es confiable; queda la venta en efectivo sin turno, que es decisión del negocio) |
| 2 | Seguridad | 2 | **4** (falta separar el rol de PostgreSQL de migraciones del de operación) |

**Puntaje ponderado: 83 / 130 = 64 %.** Queda **un bloqueante**: offline móvil (etapa 4). Para un piloto de **Retail de escritorio** (sin la dimensión 3) el puntaje es 77 / 115 = **67 %**, y lo que falta es sobre todo la etapa 3 (instalación y actualización).

La CI de las dos ramas (`4d2c15d` y `d77a4a4`) quedó en verde con estas correcciones. Con eso la dimensión 5 (Pruebas) se confirma en 4.

---

## 9. Avance — Etapa 3: instalación, actualización y diagnóstico (rama `etapa3-instalacion`)

| Punto | Commit | Resultado |
|---|---|---|
| Asistente de conexión | `6f4f117`, `5e29063` | Sin base o con PostgreSQL caído, la app ya no se cierra: muestra la pantalla de conexión con el motivo. Dos caminos: **crear la base** con la cuenta `postgres` (no se guarda; la app crea su usuario con una clave aleatoria) o **conectar a una existente**. Errores traducidos («el servicio no está iniciado», «clave incorrecta»…) |
| Credencial en el Administrador de credenciales | `6f4f117` | `connection.json` sin contraseña + contraseña en el almacén de Windows. Se acabó el `.env` escrito a mano (el antiguo sigue funcionando) |
| Diagnóstico | `6f4f117`, `5e29063` | **Exportar diagnóstico**: `.zip` con resumen técnico (versión, origen de la conexión, esquema, pool) y logs redactados. Disponible en la pantalla de conexión, en el menú de usuario (supervisor o más) y en Ajustes |
| Actualizador | `d3cb0ea` | `tauri-plugin-updater` con firma verificada, aviso para administradores, backup previo opcional e instalación pasiva con reinicio |
| Publicación | `d3cb0ea` | `release.yml`: la etiqueta `vX.Y.Z` crea un release en borrador con el instalador y `latest.json`; `scripts/bump-version.mjs` mantiene coherente la versión. Pasos en `docs/PUBLICAR_VERSION.md` |

Verificación local: `tsc` ✅, vitest 332/332 ✅, clippy `-D warnings` ✅, `cargo test --lib` 300 ✅ (las mismas 5 que requieren base de datos). **Falta probar el asistente y el actualizador en la app real.**

### Lo que queda fuera de esta etapa

- **Firma Authenticode del instalador:** requiere comprar un certificado. Sin ella, la primera instalación muestra el aviso de SmartScreen; las actualizaciones no.
- **PostgreSQL se sigue instalando aparte:** el asistente evita el SQL y el `.env`, pero no instala el servidor.
- **El flujo de publicación nunca se ha ejecutado:** necesita los secretos de firma en GitHub y una primera etiqueta.
- **Rol de PostgreSQL separado para migraciones y operación:** pendiente de la etapa de seguridad.

### Notas actualizadas

| # | Dimensión | Antes | Después |
|---|---|---|---|
| 6 | Observabilidad | 3 | **4** (logs en archivo + diagnóstico exportable) |
| 8 | Despliegue y actualización | 1 | **3** (sube a 4 con la primera publicación real y la firma Authenticode) |

**Puntaje ponderado: 89 / 130 = 68 %.** Queda un bloqueante, el offline móvil (etapa 4). Para un piloto de **retail de escritorio** (sin la dimensión 3): 83 / 115 = **72 %**.

---

## 10. Avance — Etapa 4: app móvil de rutas (rama `etapa4-movil`)

| Hallazgo original | Corrección (`c3990be`) |
|---|---|
| Venta sin transacción: dos toques rápidos podían vender dos veces el mismo stock | Escrituras en fila (una a la vez). El plugin SQL no garantiza la misma conexión, así que `BEGIN/COMMIT` no es fiable; cada escritura es una sola sentencia y las de varios pasos son idempotentes |
| Id de la venta con `SELECT MAX(id)` | `INSERT … RETURNING id` |
| Esquema solo con `CREATE IF NOT EXISTS`, sin migraciones | `PRAGMA user_version` + lista de migraciones; la 1 es el esquema actual (los celulares instalados no cambian). Datos de una versión más nueva no se abren |
| Si se pierde el celular, se pierden las ventas no enviadas | **Respaldo del celular** en *Mi jornada*: archivo con todo (ventas pendientes incluidas) para Drive/correo, aviso si hay ventas sin enviar y el último respaldo tiene más de 4 horas, y restauración en un celular nuevo conservando los ids |

Pruebas contra SQLite real: 8 nuevas (sobreventa simultánea, ids distintos, migraciones nuevas y rechazadas, respaldo y restauración). Vitest 340/340 ✅, `tsc` ✅.

### Lo que queda

- **No se ha probado en un celular real:** compilación Android, guardar el archivo con el selector del sistema y restaurar.
- **El respaldo es manual:** sin internet no hay sincronización automática. Es el diseño actual (envío por archivo de jornada); una sincronización en línea sería un proyecto aparte.
- **El README todavía lo describe como prototipo (*mock*):** cambiarlo es decisión del negocio después de un piloto.

### Notas actualizadas

| # | Dimensión | Antes | Después |
|---|---|---|---|
| 3 | Offline y sincronización (rutas) | 2 🔴 | **3** (sube a 4 tras un piloto en celulares reales) |

**Puntaje ponderado: 92 / 130 = 71 %.** Ya **no quedan dimensiones bloqueantes** (ninguna en 2 o menos entre las de peso x3). Retail de escritorio: 83 / 115 = **72 %**.

---

## 11. Revisión de código de las 4 etapas (`main...etapa4-movil`)

Una revisión de código de toda la rama encontró 11 problemas importantes. Todos quedaron corregidos:

| # | Problema | Origen | Corrección |
|---|---|---|---|
| 1 | Con el IVA por defecto (19 %), el administrador rechazaba **todas** las ventas del celular | Antes de las etapas | `e02c5ef`: el IVA incluido lo calcula el administrador |
| 2 | Las ventas con descuento por línea se rechazaban (celular, vista previa y servidor usaban reglas distintas) | Antes de las etapas | `e02c5ef`: un solo contrato (subtotal bruto, descuento total) |
| 3 | Las ventas en tiendas de ruta se rechazaban porque la tienda no es un cliente con documento | Antes de las etapas | `0a7f4dd`: entran sin cliente; la tienda queda en la jornada |
| 4 | Una venta rechazada nunca se podía volver a enviar | Antes de las etapas | `2c0eda1`: reimportar el mismo archivo reintenta solo las rechazadas |
| 5 | Caja desapareció del menú de escritorio (no había cómo cerrar un turno) | `bb130ac` | `29a19c5` + prueba de menú |
| 6 | Anular una venta sin turno restaba su efectivo del turno abierto (faltante falso en el Z) | `a617670` | `813f93b` |
| 7 | Sin turno abierto, el efectivo que sí entró a caja se devolvía sin registro | `a617670` | `813f93b` |
| 8 | Con PostgreSQL caído, cualquiera podía cambiar la base sin PIN | Etapa 3 | `0c3b911` |
| 9 | "Crear la base" en una segunda caja dejaba sin conexión a la primera | Etapa 3 | `e2448c9`: un usuario por caja |
| 10 | Restaurar el respaldo del celular podía dejarlo bloqueado si fallaba a mitad | Etapa 4 | `2247e42`: validación previa y restauración repetible |
| 11 | Restaurar borraba visitas y tiendas sin enviar | Etapa 4 | `2247e42` |

Además, al revisar el plan de contingencia apareció un fallo de la etapa 2: en un equipo nuevo, "Restaurar datos desde un backup" (pantalla de licencia) se rechazaba (`e00b31e`).

Los puntos 1 a 4 significan que **la importación de jornadas del celular nunca habría funcionado en producción**: la revisión justificó su costo. La nota de la dimensión 3 se mantiene en 3 hasta un piloto real.

### Segunda revisión (sobre los arreglos de la primera)

Encontró 5 problemas más, todos en los arreglos nuevos, y quedaron corregidos:

| # | Problema | Corrección |
|---|---|---|
| 1 | Una venta anulada en el celular dejaba la jornada fuera de los reportes para siempre | Las anuladas no se importan ni cuentan como rechazo |
| 2 | Reimportar una jornada con un dato inválido la reprocesaba cada vez | Cada rechazo dice si es reintentable (stock, producto, cliente) o definitivo |
| 3 | Restaurar el celular podía borrar ventas hechas después de una restauración cortada | Con una restauración a medias el celular no deja vender ni guardar |
| 4 | La validación del respaldo del celular no comprobaba columnas reales ni referencias | Se valida contra las tablas antes de borrar |
| 5 | Con un usuario por caja, restaurar un backup en el escritorio fallaba si otra caja estaba conectada | El usuario dueño recibe `pg_signal_backend` al crear la segunda caja |

---

## 12. Lo que falta para entregar

### Pruebas manuales (no se pueden automatizar desde aquí)

| # | Prueba | Dimensión que sube |
|---|---|---|
| 1 | Escritorio: crear la base con el asistente, crear administrador y cajero, vender, anular con PIN de supervisor, abrir y cerrar caja, backup y restauración | Seguridad, UI, despliegue |
| 2 | Que la política de seguridad de la ventana (CSP) no bloquee mapas, PDF, capacitación ni fotos de productos | Seguridad |
| 3 | Android: compilar, vender en una tienda de ruta, cerrar la jornada, importarla en el escritorio; respaldo y restauración del celular | Offline móvil (3 → 4) |
| 4 | Cargar la clave del actualizador en GitHub, publicar `v0.2.0` y ver que una caja con `0.1.0` se actualice sola | Despliegue (3 → 4) |

Con las cuatro sin problemas, la nota esperada es **~80 %** (piloto controlado).

### Decisiones y compras

- **Certificado de firma de código** para Windows (quita el aviso de SmartScreen).
- **Piloto real** de 1 a 2 semanas en una tienda con un vendedor de ruta.

Con el piloto y el certificado: **~85–90 %**, listo para clientes.

### Mejoras menores pendientes

- Separar el usuario de PostgreSQL de migraciones del de operación diaria.
- Partir `Sales.tsx` y `Settings.tsx` (más de 1.100 líneas cada uno).
- Riesgos abiertos de ventas: ver [docs/RIESGOS_VENTAS.md](docs/RIESGOS_VENTAS.md).
