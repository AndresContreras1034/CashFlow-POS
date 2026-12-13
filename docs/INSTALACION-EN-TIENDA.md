# Instalacion de CashFlow POS en la tienda

## Requisitos

- Windows 10 u 11 de 64 bits.
- PostgreSQL 18 instalado y en ejecucion en este equipo, o una instancia PostgreSQL accesible por red.
- La contrasena del administrador de PostgreSQL (usuario `postgres`), la que se eligio al instalarlo.
- El instalador de CashFlow POS incluido en esta entrega.

## Instalar y configurar

1. Instala PostgreSQL 18 con el instalador oficial para Windows. Anota la contrasena del usuario `postgres` y deja el puerto en 5432.
2. Ejecuta `CashFlow POS_<version>_x64-setup.exe` y completa la instalacion.
3. Abre CashFlow POS. En el primer arranque aparece **Conecta la base de datos**:
   - **Crear la base** (instalacion nueva): escribe la contrasena de `postgres` y pulsa *Crear base y conectar*. La aplicacion crea su propio usuario (`cashflow_pos`) con una clave aleatoria, crea la base `pos_db` y sus tablas. La contrasena de `postgres` no se guarda.
   - **Conectar a una existente** (otra caja, reinstalacion o servidor en red): escribe servidor, base, usuario y contrasena, pulsa *Probar conexion* y despues *Guardar y conectar*.

   Los datos de conexion quedan en `%APPDATA%\com.toonk.pos\connection.json` y la contrasena en el Administrador de credenciales de Windows (nunca en un archivo).

4. Si PostgreSQL no responde al abrir la aplicacion, aparece la misma pantalla con el motivo (servicio detenido, clave incorrecta, base inexistente). Desde ahi tambien se puede **Exportar diagnostico** para enviarlo a soporte.

> Instalaciones anteriores: el archivo `%APPDATA%\com.toonk.pos\.env` con `DATABASE_URL` sigue funcionando. Si se guarda una conexion con el asistente, esa tiene prioridad.

5. Completa la activacion de licencia para ese equipo usando el identificador de instalacion que muestra la aplicacion. Emite la licencia con la herramienta del propietario y transfiere solo el archivo de licencia; nunca copies la clave privada al equipo de la tienda.
6. Crea el usuario administrador que pide la aplicacion (nombre y PIN de 4 a 8 digitos). Despues, en Ajustes > Usuarios, crea un usuario para cada persona que use la caja con su rol (cajero, supervisor o administrador). Ver docs/USUARIOS_Y_PERMISOS.md.

## Importante

- No incluyas contrasenas reales, archivos `.env`, claves privadas ni datos de clientes en la entrega.
- Si se usa una base de datos en red, configura PostgreSQL para aceptar conexiones desde el equipo de la tienda y limita el acceso con el firewall.
- Verifica la conexion, la licencia, una venta de prueba y la impresion antes de empezar a operar. Configura tambien las copias de seguridad para la base de datos que se utilizara en produccion.
