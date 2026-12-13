# Instalación de CashFlow POS en la tienda

Tiempo aproximado: **15 minutos** con una sola caja, **30 minutos** por equipo con varias.
No hace falta escribir SQL ni editar archivos.

## ¿Una caja o varias?

| Tienda | Base de datos |
|---|---|
| **Una sola caja** (lo más común) | **Base incluida**: viene dentro del instalador. Sáltate el paso 1 |
| **Varias cajas** sobre los mismos datos | PostgreSQL instalado aparte en el equipo principal (paso 1) |

Detalle de la base incluida: [BASE_INCLUIDA.md](BASE_INCLUIDA.md).

## Requisitos

- Windows 10 u 11 de 64 bits.
- El instalador `CashFlow POS_<versión>_x64-setup.exe` y el archivo de licencia de este equipo.
- Solo con varias cajas: **PostgreSQL 18** en el equipo principal y la contraseña de su
  administrador (usuario `postgres`).

## Paso a paso

### 1. Instalar PostgreSQL (solo con varias cajas)

Usa el instalador oficial de PostgreSQL 18 para Windows. **Anota la contraseña del usuario
`postgres`** y deja el puerto en `5432`. El resto de opciones pueden quedar como vienen.

### 2. Instalar CashFlow POS

Ejecuta `CashFlow POS_<versión>_x64-setup.exe`. Mientras el instalador no tenga firma de
Windows, aparece el aviso azul *«Windows protegió su PC»*: pulsa **Más información →
Ejecutar de todas formas**. Las actualizaciones posteriores no muestran este aviso.

### 3. Conectar la base de datos

Al abrir CashFlow POS por primera vez aparece **Conecta la base de datos**:

- **Base incluida** (una sola caja): pulsa *Usar la base incluida*. Tarda alrededor de un
  minuto la primera vez. No hay nada que escribir.
- **Crear la base** (primera caja de la tienda): escribe la contraseña de `postgres` y pulsa
  *Crear base y conectar*. La aplicación crea su propio usuario con una clave aleatoria, la
  base `pos_db` y todas las tablas. La contraseña de `postgres` **no se guarda**.
- **Otra caja que usa la misma base:** usa también *Crear la base*, con el servidor donde
  está PostgreSQL. Como la base ya existe, esa caja recibe **su propio usuario** y las
  demás cajas no se ven afectadas.
- **Conectar a una existente:** si te dieron servidor, base, usuario y contraseña. Pulsa
  *Probar conexión* y después *Guardar y conectar*.

Los datos de conexión quedan en `%APPDATA%\com.toonk.pos\connection.json` y la contraseña en
el **Administrador de credenciales de Windows**, nunca en un archivo.

### 4. Activar la licencia

La aplicación muestra el **identificador de instalación** de este equipo. Envíalo a quien
emite la licencia e importa el archivo que te devuelva (*Importar archivo de licencia*). Solo
se transfiere ese archivo; la clave privada del emisor nunca sale de su equipo.

### 5. Crear los usuarios

La aplicación pide crear el primer **administrador** (nombre y PIN de 4 a 8 dígitos). Después,
en **Ajustes → Usuarios**, crea un usuario para cada persona con su rol: cajero, supervisor
o administrador. Detalle en [USUARIOS_Y_PERMISOS.md](USUARIOS_Y_PERMISOS.md).

### 6. Configurar los backups (no lo dejes para después)

En **Ajustes → Backup**:

1. Activa el backup automático diario.
2. Define la contraseña de cifrado y **guárdala fuera del PC**: sin ella no se puede restaurar.
3. Haz que el backup salga del equipo: carpeta dentro de OneDrive o Google Drive, envío por
   correo, o ambos.
4. Pulsa **Hacer backup ahora** y comprueba que el archivo aparece en el destino.

Qué hacer si el equipo falla: [CONTINGENCIA.md](CONTINGENCIA.md).

### 7. Prueba final

Antes de abrir la tienda: una venta de prueba, impresión del ticket, apertura y cierre de
caja con su informe Z, y un backup exitoso.

## Si la base está en otro equipo de la red

En el servidor de PostgreSQL:

- Permite conexiones desde la red de la tienda (`listen_addresses` en `postgresql.conf` y una
  regla en `pg_hba.conf` para la subred de la tienda).
- Abre el puerto `5432` en el firewall **solo para los equipos de la tienda**.

En cada caja, en el paso 3, escribe el nombre o la IP del servidor en lugar de `localhost`.

## Actualizaciones

Cuando hay una versión nueva, al entrar un **administrador** aparece un aviso *«Hay una
versión nueva»*. Con **Ver e instalar**, la aplicación hace un backup (opción marcada por
defecto), descarga la actualización, comprueba su firma, la instala y se reinicia. También
se puede buscar a mano en **Ajustes → Conexión y soporte**.

## Problemas frecuentes

| Lo que pasa | Qué hacer |
|---|---|
| Al abrir aparece *«No se pudo conectar con la base de datos»* | Lee el motivo en pantalla. Si dice que no hay servidor: *Servicios de Windows → postgresql-x64-18 → Iniciar* |
| *«Usuario o contraseña incorrectos»* | Alguien cambió la clave en PostgreSQL. Un técnico borra `%APPDATA%\com.toonk.pos\connection.json` y vuelve a conectar desde el paso 3 |
| No sé qué pasa | **Exportar diagnóstico** (en la pantalla de conexión, en el menú de usuario o en Ajustes → Conexión y soporte) y envía el `.zip` a soporte. No contiene contraseñas ni datos de clientes |
| Un cajero no puede hacer algo | Es por su rol: un supervisor lo autoriza con su PIN en el momento |
| Un usuario quedó bloqueado | Espera 5 minutos, o un administrador le restablece el PIN en Ajustes → Usuarios |

## Instalaciones anteriores

El archivo `%APPDATA%\com.toonk.pos\.env` con `DATABASE_URL` sigue funcionando. Si se guarda
una conexión con el asistente, esa tiene prioridad.

## Importante

- No incluyas contraseñas reales, archivos `.env`, claves privadas ni datos de clientes en la
  entrega.
- Nunca uses la cuenta `postgres` como conexión diaria de la aplicación: el asistente crea un
  usuario propio para eso.
