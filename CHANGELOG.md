# Cambios — CashFlow POS, Rutas comerciales (PC)

Formato: [Keep a Changelog](https://keepachangelog.com/es-ES/1.1.0/). Versiones con
[versionado semántico](https://semver.org/lang/es/): MAYOR cuando una tienda tenga que hacer algo
a mano al actualizar, MENOR para funciones nuevas, PARCHE para correcciones. Las etiquetas son
`rutas-pc-vX.Y.Z` (ver `docs/PUBLICAR_VERSION.md`).

## [Sin publicar]

## [0.1.1] — 2026-12-13

### Agregado
- Inicio de sesión y usuarios; el backend rechaza todo comando sin sesión.
- Firma de jornadas del celular, celulares vinculados y revisión de precios contra el catálogo.
- Logs en archivo con rotación diaria y registro de cierres inesperados.
- Backup con la app cerrada (tarea programada de Windows) y descifrado manual de backups.
- Pantalla de conexión a la base de datos: ya no hace falta editar el `.env`.
- Actualizaciones firmadas con canal propio (`rutas-pc-estable`) y backup previo.
- CI con PostgreSQL y pruebas críticas (inicio de sesión, restauración, jornadas).
- Recuperación de acceso desde el equipo (`--recover-access`) y cierre de sesión tras 30 minutos sin actividad.
- Política de seguridad de contenido (CSP) activada.
- Copia de cada backup en una segunda carpeta (OneDrive, Google Drive, USB o red), verificada y con las 10 más recientes.

### Cambiado
- Mensajes claros con código (`JOR-…`) al importar jornadas.
- El PDF de facturas carga mucho más rápido (594 kB → 60 kB) y cada PDF pesa menos.

### Seguridad
- Dependencias de Rust al día según `cargo audit`: correo SMTP (lettre), lectura de Excel (calamine) y su zip, entre otras.

## [0.1.0]
- Primera versión entregada.
