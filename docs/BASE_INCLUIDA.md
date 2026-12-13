# Base incluida (PostgreSQL dentro del instalador)

El instalador trae PostgreSQL 18. En una tienda con **una sola caja**, el asistente
de conexión ofrece **Base incluida**: un clic, sin instalar PostgreSQL ni escribir
contraseñas.

## Cómo funciona

| | |
|---|---|
| **Dónde están los datos** | `%LOCALAPPDATA%\CashFlowPOS\base-incluida\pgdata` |
| **Registro del servidor** | `%LOCALAPPDATA%\CashFlowPOS\base-incluida\postgresql.log` |
| **Cuándo corre** | Arranca al abrir CashFlow POS y se apaga al cerrarla. No es un servicio de Windows y no pide permisos de administrador |
| **Red** | Escucha solo en `127.0.0.1`: ningún otro equipo puede conectarse |
| **Puerto** | El primero libre entre 5433 y 5450 (5432 suele ser de otro PostgreSQL) |
| **Contraseñas** | Aleatorias. La del superusuario (`cashflow_admin`) y la del usuario de la app quedan en el Administrador de credenciales de Windows; nadie las tiene que escribir |
| **Idioma** | Orden alfabético del español de Colombia (ICU `es-CO`), sin depender del idioma de Windows |
| **Backups** | Iguales que con cualquier PostgreSQL. Usan el `pg_dump` incluido |

Los datos están **fuera** de la carpeta de la app a propósito: la casilla
«Eliminar datos de la aplicación» del desinstalador borra
`%LOCALAPPDATA%\com.toonk.pos`, pero no toca `CashFlowPOS\base-incluida`.

## Cuándo NO usarla

- **Varias cajas sobre la misma base.** La base incluida no acepta conexiones de
  otros equipos. Instala PostgreSQL aparte en el equipo principal y usa *Crear la
  base* (ver [INSTALACION-EN-TIENDA.md](INSTALACION-EN-TIENDA.md)).
- **Un servidor dedicado** que debe estar encendido aunque nadie use la caja.

## Actualizaciones de CashFlow POS

Antes de instalar una actualización, la app apaga la base incluida (Windows no
deja reemplazar un `postgres.exe` en uso). Al reabrir, arranca sola con los
mismos datos.

## Problemas

| Lo que pasa | Qué hacer |
|---|---|
| «La base incluida no arrancó» | El mensaje muestra las últimas líneas del registro. Lo más común: poco espacio en disco o un antivirus que bloquea `postgres.exe` |
| «No se encuentra la base incluida» | Alguien borró o movió la carpeta de datos. Restaura el último backup (ver [CONTINGENCIA.md](CONTINGENCIA.md)) |
| «Falta su clave en el Administrador de credenciales» | Se borró la credencial `CashFlow-POS / embedded-admin-password`. Cierra la app, mueve la carpeta `base-incluida` a otro lugar y vuelve a usar *Base incluida*; luego restaura un backup |

Al **Exportar diagnóstico**, el informe dice si la base incluida existe y dónde.

## Para desarrolladores

- Los binarios no se versionan. `node scripts/fetch-postgres.mjs` descarga los
  oficiales de EDB, verifica su huella SHA-256 y deja en `src-tauri/pgsql/` solo
  lo necesario (~75 MB; ~25 MB comprimidos en el instalador). La publicación
  (`release.yml`) lo hace sola.
- Sin esos binarios la app compila igual y el asistente no muestra la opción.
- Código: `src-tauri/src/modules/connection/embedded.rs`. Prueba de punta a
  punta: `cargo test --test embedded_database` (necesita los binarios; en la CI
  de Linux se omite).

### Cambiar de versión de PostgreSQL

- **Menor** (18.7 → 18.8): cambia `VERSION` y `SHA256` en
  `scripts/fetch-postgres.mjs`. Los datos sirven tal cual.
- **Mayor** (18 → 19): **no** basta con cambiar el script. Una carpeta de datos
  creada por la 18 no arranca con la 19. Antes hay que implementar la migración
  (backup con la 18 y restauración en una base nueva con la 19). Hasta entonces,
  mantener la 18.
