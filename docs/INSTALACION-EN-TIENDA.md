# Instalacion de CashFlow POS en la tienda

## Requisitos

- Windows 10 u 11 de 64 bits.
- El instalador de CashFlow POS incluido en esta entrega. Ya trae PostgreSQL: no hay que instalar nada mas.

## Instalar y configurar

1. Ejecuta `CashFlow POS_<version>_x64-setup.exe` y completa la instalacion. Mientras el instalador no tenga firma de codigo, Windows puede mostrar "Windows protegio su PC": pulsa *Mas informacion* -> *Ejecutar de todas formas*.
2. Inicia CashFlow POS. La primera vez crea la base de datos sola y puede tardar un minuto en abrir. No la cierres ni apagues el equipo mientras tanto.
   - Los datos quedan en `%LOCALAPPDATA%\CashFlowPOS\base-incluida`. No borres esa carpeta.
   - Si el equipo ya tenia una conexion en `%APPDATA%\com.toonk.pos\.env`, la app sigue usando esa base.
3. Entra con usuario `admin` y contrasena `admin`. Desde Ajustes -> Usuarios se crean los demas usuarios.
4. Completa la activacion de licencia para ese equipo usando el identificador de instalacion que muestra la aplicacion. Emite la licencia con la herramienta del propietario y transfiere solo el archivo de licencia; nunca copies la clave privada al equipo de la tienda.
5. En Ajustes -> Copias de seguridad, define la contrasena de cifrado y activa **Backup con la app cerrada** (ver `docs/RESTAURACION.md`).
6. Registra el PC en el rele (sin esto no se pueden vincular celulares): en Ajustes -> Sincronizacion, haz **7 clics sobre el titulo "Sincronizacion"**, escribe el codigo de arranque del rele si ya habia otro PC registrado y pulsa **Registrar este PC**.
7. Crea los vendedores en Trabajadores y usa **Vincular celular** en cada uno.

Si mas adelante PostgreSQL deja de responder o cambia la contrasena, la app vuelve a mostrar la pantalla de conexion al arrancar, con el motivo (servicio detenido, contrasena incorrecta, base inexistente). Con la app funcionando la conexion no se puede cambiar desde la interfaz.

## Si se olvida la contrasena

Otro usuario con sesion puede restablecerla en Ajustes -> Usuarios. Si nadie puede entrar (por ejemplo, se olvido la del unico administrador), en el equipo de la tienda, desde CMD:

```bat
set CASHFLOW_NEW_PASSWORD=UNA_CONTRASENA_NUEVA
"%LOCALAPPDATA%\CashFlow POS\pos.exe" --recover-access NOMBRE_DE_USUARIO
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

**Sin la contraseña de cifrado no se crea NINGUN backup** (ni automatico ni manual). Definela el
primer dia y anotala fuera del equipo.

## Importante

- No incluyas contrasenas reales, archivos `.env`, claves privadas ni datos de clientes en la entrega.
- Verifica la conexion, la licencia, una venta de prueba y la impresion antes de empezar a operar. Configura tambien las copias de seguridad para la base de datos que se utilizara en produccion.
