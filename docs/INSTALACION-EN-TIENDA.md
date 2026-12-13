# Instalacion de CashFlow POS en la tienda

## Requisitos

- Windows 10 u 11 de 64 bits.
- PostgreSQL 18 instalado y en ejecucion en este equipo, o una instancia PostgreSQL accesible por red.
- Una base de datos vacia llamada `pos_db` y un usuario dedicado para la aplicacion.
- El instalador de CashFlow POS incluido en esta entrega.

## Preparar PostgreSQL

En SQL Shell (psql) o pgAdmin, conectado como administrador de PostgreSQL, crea un usuario y una base de datos. Cambia la contrasena de ejemplo por una contrasena segura:

```sql
CREATE ROLE cashflow_pos LOGIN PASSWORD 'CAMBIAR_POR_UNA_CLAVE_SEGURA';
CREATE DATABASE pos_db OWNER cashflow_pos;
```

No reutilices la contrasena del administrador de PostgreSQL para la aplicacion.

## Instalar y configurar

1. Ejecuta `CashFlow POS_<version>_x64-setup.exe` y completa la instalacion. Mientras el instalador no tenga firma de codigo, Windows puede mostrar "Windows protegio su PC": pulsa *Mas informacion* -> *Ejecutar de todas formas*.
2. Inicia CashFlow POS. Como el equipo aun no tiene conexion configurada, aparece la pantalla **Conexion a la base de datos**:
   - Servidor `localhost` (o el nombre o IP del servidor si PostgreSQL esta en otro equipo), puerto `5432`.
   - Usuario y contrasena de PostgreSQL (los de `cashflow_pos`) y nombre de la base `pos_db`.
   - Pulsa **Probar conexion**. Si la base no existe, la pantalla lo indica y la crea al guardar (el usuario necesita permiso para crear bases).
   - Pulsa **Guardar y reiniciar**. La app guarda la conexion en `%APPDATA%\com.toonk.pos\.env` y se reinicia; no hace falta editar ese archivo.
3. En el primer arranque con la base, la aplicacion crea el esquema ejecutando sus migraciones. El usuario de PostgreSQL debe ser propietario de `pos_db`.
4. Completa la activacion de licencia para ese equipo usando el identificador de instalacion que muestra la aplicacion. Emite la licencia con la herramienta del propietario y transfiere solo el archivo de licencia; nunca copies la clave privada al equipo de la tienda.
5. Crea el usuario administrador en la pantalla de configuracion inicial. No hay usuario ni contrasena por defecto. Desde Ajustes -> Usuarios se crean los demas usuarios.
6. En Ajustes -> Copias de seguridad, define la contrasena de cifrado y activa **Backup con la app cerrada** (ver `docs/RESTAURACION.md`).

Si mas adelante PostgreSQL deja de responder o cambia la contrasena, la app vuelve a mostrar la pantalla de conexion al arrancar, con el motivo (servicio detenido, contrasena incorrecta, base inexistente). Con la app funcionando la conexion no se puede cambiar desde la interfaz.

## Si se olvida la contrasena

Otro usuario con sesion puede restablecerla en Ajustes -> Usuarios. Si nadie puede entrar (por ejemplo, se olvido la del unico administrador), en el equipo de la tienda, desde CMD:

```bat
set CASHFLOW_NEW_PASSWORD=UNA_CONTRASENA_NUEVA
"C:\Program Files\CashFlow POS\CashFlow POS.exe" --recover-access NOMBRE_DE_USUARIO
set CASHFLOW_NEW_PASSWORD=
```

Pone la contrasena nueva (minimo 8 caracteres), reactiva el usuario si estaba desactivado y lo deja en la auditoria como "recuperacion-local". Usa la conexion guardada en el equipo: solo funciona donde ya esta configurada la base. Si el usuario no existe, muestra la lista de usuarios.

## Actualizar

Con la sesion iniciada, la app avisa cuando hay una version nueva ("Ver e instalar"); tambien se busca en Ajustes -> Actualizaciones. Antes de instalar hace un backup, descarga el instalador, comprueba su firma y se reinicia. Para volver a una version anterior, ver `docs/PUBLICAR_VERSION.md` -> *Volver a la version anterior*.

## Copias de seguridad

En Ajustes -> Backups:

1. Activa "Backup con la app cerrada" para que el backup se haga aunque nadie abra la app.
2. En "Copia fuera del equipo" elige una carpeta de OneDrive o Google Drive (o una USB o carpeta de red). Cada backup se copia alli, verificado, y se guardan los 10 mas recientes. Sin esto, si el equipo se dana o lo roban, se pierden los datos.
3. Haz un backup de prueba y comprueba que aparezca en las dos carpetas.

## Importante

- No incluyas contrasenas reales, archivos `.env`, claves privadas ni datos de clientes en la entrega.
- Si se usa una base de datos en red, configura PostgreSQL para aceptar conexiones desde el equipo de la tienda y limita el acceso con el firewall.
- Verifica la conexion, la licencia, una venta de prueba y la impresion antes de empezar a operar. Configura tambien las copias de seguridad para la base de datos que se utilizara en produccion.
