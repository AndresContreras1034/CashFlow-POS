# Auditoría de seguridad y robustez del PC — 2026-12-24

Revisión **solo de lectura** del código de la app de escritorio (Tauri + Rust + PostgreSQL + React) sobre la rama
`perf/pc-auditoria-escala`. Contexto de riesgo: **un PC de tienda con 1–3 usuarios**, con la base en el mismo equipo;
el atacante realista es alguien con acceso físico/sesión de Windows (cajero curioso, ex-empleado, visita), no un
atacante remoto. Tamaño del arreglo: S (< 1 h), M (medio día), L (diseño + migración + pantalla).

## Resumen

La base es **sólida** donde más importa: todo comando exige sesión por defecto (lista de excepciones, no de
protegidos), contraseñas con Argon2id, sin inyección SQL, secretos en el Administrador de credenciales de Windows,
CSP estricta sin `eval`/`innerHTML`, montos de venta validados con control de desbordamiento. Los puntos débiles son
de **política** (no hay roles ni cierre de sesión por inactividad) y unos detalles pequeños que se arreglan sin
cambiar nada visible.

## Hallazgos priorizados

### A. [ALTA · L · decide el dueño] No hay roles: cualquier usuario puede ejecutar cualquier comando
- `src-tauri/src/modules/auth/mod.rs:8` («Sin roles: todos los usuarios tienen el mismo acceso»); `auth/gate.rs:21-38`
  solo distingue *Public / SetupOnly / Authenticated*. No existe columna de rol en `app_users` (`migrations/043`).
- Respuesta a la pregunta: **sí**, un cajero con sesión puede llamar directo (o desde la pantalla) a anular ventas
  (`void_sale`), ajustar stock, cambiar precios/costos, ver nómina, cerrar nómina, restaurar un respaldo, crear o
  desactivar usuarios y restablecer la contraseña del administrador (`auth_reset_user_password`,
  `auth/handlers.rs:~395`). El BACKEND no valida rol porque no hay rol; tampoco el front lo oculta.
- Riesgo real: bajo si todos son dueños/familia; **medio-alto con un empleado contratado** (puede anular ventas en
  efectivo y restablecer la clave del dueño; todo queda en auditoría con su usuario, pero después del hecho).
- Arreglo propuesto: columna `role` (`admin`/`cajero`), y un mapa `min_role_for(command)` en `gate.rs` (ya es el
  punto único por nombre de comando, así que no hay que tocar cada módulo). Cajero: vender, buscar, fiados, cobrar;
  admin: todo lo demás. Requiere migración (099+), pantalla de usuarios y decisión del dueño sobre qué puede el cajero.

### B. [MEDIA · M · visible → dueño] La sesión no expira ni se bloquea por inactividad
- `src-tauri/src/session.rs:18-40` (sesión global del proceso, sin hora de último uso); no hay temporizador en el
  front. Un PC desatendido con la app abierta queda con sesión indefinida.
- Arreglo: bloqueo tras N minutos sin actividad (pide la contraseña de nuevo, sin cerrar la caja). Cambia el
  comportamiento visible: lo decide el dueño.

### C. [MEDIA · M · migración] El límite de intentos de login vive en memoria
- `auth/throttle.rs:10-11,59-65`: 5 fallos → 5 min por usuario; un reinicio de la app lo borra (el propio comentario
  lo asume), así que 5 intentos por arranque. Argon2id encarece cada intento, y todo intento fallido queda en
  auditoría. Riesgo real: bajo-medio con acceso físico.
- Arreglo: persistir contador y `locked_until` en `app_users` (migración) y backoff creciente. Cambia el formato de
  datos → dueño.
- Sub-hallazgo **S (se arregla)**: el mapa de intentos crece sin límite con cada nombre distinto probado
  (`throttle.rs:20-22,42`). Solo memoria, pero se puede acotar.

### D. [MEDIA · S · se arregla] El usuario escrito en un login fallido se guarda en logs y auditoría tal cual
- `auth/handlers.rs:213` (`tracing::warn!(user = %username …)`) y `:226` (resumen de auditoría) guardan lo escrito
  en el campo «usuario» aunque el usuario NO exista. Es común escribir la **contraseña en el campo de usuario**: queda
  en el archivo de log y en la tabla `audit_events`, que viaja en los respaldos.
- Arreglo: si el usuario no existe, no se guarda el texto (se registra «usuario desconocido» y solo su longitud).

### E. [MEDIA · S · se arregla] Precio y costo de un producto sin tope superior
- `inventory/service.rs:263` y `:319/:325` solo rechazan negativos. Con un precio de 9×10¹⁸ la venta ya se rechaza
  (`AmountOverflow`), pero las SUM de reportes (`BIGINT`) pueden desbordar y romper pantallas. Deudas y fiados sí
  tienen tope (`debts/service.rs:32`, `fiados/service.rs:18`).
- Arreglo: tope razonable (1×10¹² centésimas = 10 000 millones) en crear/editar variante.

### F. [BAJA · S · se arregla] Exportar inventario/plantilla no valida la ruta
- `inventory/export.rs:385-` y `:532-`: solo agrega `.xlsx` si falta; no exige ruta absoluta (una relativa se
  resuelve contra la carpeta de trabajo). `save_report_csv` y `save_purchase_pdf` sí exigen absoluta + extensión +
  tamaño (`reports/handlers.rs:~396`, `suppliers/handlers.rs:347`). La ruta siempre sale del diálogo de guardar, así
  que es defensa en profundidad.
- Arreglo: exigir ruta absoluta.

### G. [MEDIA · M · visible → dueño] Los respaldos no van cifrados salvo que el dueño ponga clave
- `backup/crypto.rs`, `backup/secrets.rs`: el cifrado es opcional (clave en el almacén de Windows). Un `.dump` sin
  cifrar contiene clientes (teléfonos, direcciones), ventas, nóminas y los hashes Argon2 de los usuarios; también se
  copia a la carpeta espejo / correo. Riesgo: robo o pérdida de la USB/carpeta espejo. **P8 (clave de cifrado) es
  decisión del dueño**: no se toca. Recomendación: avisar en «Por hacer» si el respaldo no está cifrado.

### H. [BAJA · L · se deja] `DATABASE_URL` con contraseña en texto plano en `%APPDATA%\…\.env`
- `db/setup.rs:320-350` (escritura atómica con archivo temporal). Es lo habitual en apps de escritorio con base
  local; el perfil de Windows ya limita el acceso. Los logs la ocultan (`logging.rs:127 redact_credentials`, con
  prueba). Arreglo posible: guardarla en el Administrador de credenciales (cambia el arranque; no vale el riesgo).

### I. [INFO] Recuperación de acceso desde la línea de comandos
- `lib.rs:209-290` (`--recover-access <usuario>`, clave nueva por variable de entorno, no por argumento): quien tiene
  el equipo y la configuración puede restablecer cualquier usuario; queda en auditoría con actor
  `recuperacion-local`. Es el diseño correcto para no quedar encerrado; se documenta, no se cambia.

### J. [INFO] Datos que salen del equipo (solo por acción/consentimiento)
- IA de recomendaciones (DeepSeek): apagada por defecto (`ai_settings.enabled`), contexto anonimizado con prueba
  (`reports/insights/context.rs:93`), clave en el almacén de Windows (`ai_secret.rs`).
- Geolocalizar una dirección envía el texto a `nominatim.openstreetmap.org` (`src/components/customers/CustomerForm.tsx:139`)
  al pulsar el botón; permitido por la CSP (`tauri.conf.json:34`). Aviso en pantalla opcional.

## Lo revisado y sin hallazgos

- **Autorización por comando:** `gate.rs` + `lib.rs:881-889` (filtro antes de cualquier handler); un comando nuevo
  queda protegido por defecto; pruebas en `gate.rs`. Sin base configurada solo funciona el asistente de conexión.
- **Contraseñas:** Argon2id con sal (`auth/password.rs`), 8–128 caracteres, verificación contra hash de relleno cuando
  el usuario no existe (mitiga enumeración por tiempo), mensaje único «Usuario o contraseña incorrectos». **No hay
  admin/admin por defecto**: el primer arranque obliga a crear el administrador (`auth_setup`).
- **Gestión de usuarios:** no se puede desactivar el propio usuario ni dejar cero activos; el restablecer propio
  exige la ruta con contraseña actual; todo con auditoría y bloqueo de usuarios por advisory lock.
- **Inyección SQL:** se revisaron todos los `format!` que arman SQL (≈30). Todos interpolan **constantes** o
  traducciones de enums cerrados (`debts/repository.rs:805-814`, `reports/repository.rs:725-777`,
  `customers/duplicates.rs:268-275`, `backup/restore/mod.rs:137` con lista fija `COUNTED`); los valores del usuario
  siempre van como parámetros (`bind`/`push_bind`). Sin hallazgos. (Los comodines `%`/`_` en `ILIKE` no se escapan:
  es funcional, no de seguridad.)
- **Rutas de archivo:** CSV y PDF exigen ruta absoluta, extensión y tope de 20 MB; respaldos y espejo solo tocan
  nombres `cashflow_*.dump[.enc]` (`backup/retention.rs:148`, `mirror.rs:67`). Restaurar/inspeccionar un archivo
  exige sesión (o instalación nueva).
- **Montos:** ventas validan cantidad > 0, pagos > 0, descuento, desbordamiento y suma de pagos
  (`sales/service.rs:10-80`); compras usan `checked_mul/add` (`supplier_purchases.rs:291,322,918`); deudas y fiados
  tienen tope. *No se revisaron línea por línea* nómina y devoluciones (sus pruebas de integración cubren negativos).
- **Webview:** CSP `script-src 'self'`, `object-src 'none'`, `form-action 'none'`; sin `dangerouslySetInnerHTML`/`eval`
  en el front; capacidades mínimas (`capabilities/default.json`: dialog, opener, updater, restart) y sin plugin de
  archivos ni shell.
- **Logs:** el archivo rota y se limita (`logging.rs:677`); el Modo desarrollador solo guarda mensaje y error de
  WARN/ERROR (`developer/layer.rs:34-45`) y redacta credenciales de URLs. Ninguna contraseña, clave de IA, clave de
  relé ni código de enrolamiento se escribe en logs.
- **Actor de auditoría:** con sesión siempre es el usuario de la sesión; el nombre «declarado» desde el front solo se
  usa sin sesión (`audit/actor.rs:11-30`), así que no se puede falsificar.

## Qué se arregla en esta tanda (S, sin cambio visible ni de formato de datos)

D (no guardar el usuario inexistente tipeado), E (tope de precio/costo), F (ruta absoluta al exportar), y la cota del
mapa de intentos de C. Cada uno en su rama, con prueba.

## Lo que decide el dueño

A (roles), B (bloqueo por inactividad), C (límite de intentos persistente), G (aviso/obligación de cifrar respaldos).
