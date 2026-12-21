# Cambios — CashFlow POS, Rutas comerciales (PC)

Formato: [Keep a Changelog](https://keepachangelog.com/es-ES/1.1.0/). Versiones con
[versionado semántico](https://semver.org/lang/es/): MAYOR cuando una tienda tenga que hacer algo
a mano al actualizar, MENOR para funciones nuevas, PARCHE para correcciones. Las etiquetas son
`rutas-pc-vX.Y.Z` (ver `docs/PUBLICAR_VERSION.md`).

## [Sin publicar]

### Agregado
- Inventario → **Faltantes**: vista del stock negativo como deuda que crece (desde cuándo, tendencia semanal, lo ya pedido, cantidad recomendada) y botón **Pedido hecho**, que registra el pedido sin subir el stock.

### Agregado
- Antes de aplicar migraciones pendientes sobre una base existente, la app hace un backup (`cashflow_premigracion_v<última>_<fecha>.dump`, se conservan los 5 últimos). Si ese backup falla, no se migra. Emergencia: variable `CASHFLOW_SKIP_PREMIGRATION_BACKUP=1`.
- Restauración de prueba semanal: la app restaura el último backup en una base temporal, comprueba que se lee y la borra. Si falla, aparece un aviso (se reintenta al día siguiente) y queda en Auditoría.
- `scripts/respaldar-claves.mjs`: respalda en un solo archivo cifrado con contraseña las claves de licencias y del actualizador (ver `docs/RESPALDO-CLAVES.md`).
- Entradas y salidas manuales de stock con clave de operación: un doble clic o un reintento no se aplica dos veces.

### Cambiado
- Al activar la sincronización con Drive se exige firma en las jornadas. En equipos que ya usan Drive, la migración 056 lo activa (se puede desactivar en Trabajadores → Drive).
- Mover archivos en la carpeta de Drive es atómico (se copia a un temporal, se verifica y se renombra) y se rechazan enlaces simbólicos o junctions dentro de la carpeta.

### Migraciones nuevas
- 055: clave de idempotencia en movimientos de inventario. 056: firma obligatoria si ya hay Drive. 057: resultados de la restauración de prueba.

## [0.1.4] — sin publicar todavía

### Agregado
- Trabajadores, tiendas, asignaciones, ausencias y jornadas con datos reales guardados en PostgreSQL, sin datos de demostración.
- Ventas recibidas por vendedor en Reportes, y registro en Auditoría de altas, cambios y asignaciones de trabajadores.
- Ajustes → Ticket: nombre de la impresora de tickets.
- Trabajadores → Equipo: archivo de configuración para el celular de cada vendedor, y aviso de IDs casi iguales al recibir jornadas.
- Trabajadores → Ventas por resolver: reintentar sin volver a cargar el archivo, o descartar con motivo.
- Manual de usuario del PC, también en PDF.

### Cambiado
- El PC ya no vende ni lleva caja, turnos ni arqueos: las ventas llegan de las jornadas del celular. El historial conserva anular, reimprimir y factura.

### Corregido
- La factura PDF muestra la dirección de Ajustes → Negocio en lugar de «—».
- Las ventas de jornadas entran aunque no haya existencias (quedan en negativo, con aviso). Las demás salidas no cambian.
- Una venta que llega dos veces porque el celular restauró un respaldo y volvió a cerrar ya no se duplica.
- Las confirmaciones de Backups esperan la respuesta: antes, cancelar no detenía la acción.
- Un celular revocado se puede volver a vincular.
- La recepción de jornadas ya no marca «Con errores» una venta con descuento en una línea (usa la misma regla que al guardarla).
- Las jornadas importadas antes de esta versión aparecen en el panel con el nombre real del trabajador.

### Seguridad
- `plist` actualizado: corrige dos avisos graves de `quick-xml`.

### Rendimiento
- Importar jornadas grandes es más rápido y ya no agota la tabla de candados de PostgreSQL.

## [0.1.3] — 2026-12-13

### Corregido
- Clave pública de licencias: la del emisor actual. Las licencias firmadas con la clave anterior (la de la 0.1.2) dejan de servir.

## [0.1.2] — 2026-12-13

### Cambiado
- Pantallas de auditoría y proveedores renovadas.
- Clave pública nueva para las actualizaciones: un equipo instalado con una versión anterior debe reinstalarse una vez con este instalador.

### Corregido
- Jornadas del celular: ya se aceptan las ventas con IVA y las de tiendas de ruta; las anuladas no cuentan como error y los rechazos que se pueden reintentar quedan señalados.
- Clave pública de licencias: corresponde al emisor vigente.

### Seguridad
- Dependencias de Rust sin vulnerabilidades corregibles.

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
