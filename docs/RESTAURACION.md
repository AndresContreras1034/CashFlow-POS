# Respaldo y restauración de CashFlow POS

Procedimiento para soporte y para el dueño del negocio. Cubre cómo se hacen los respaldos,
cómo restaurar en cada situación y cómo ensayarlo antes de necesitarlo.

## 1. Cómo se hacen los respaldos

| Mecanismo | Cuándo | Dónde se configura |
|---|---|---|
| Programado | A la hora y en los días elegidos, con la app abierta | Ajustes → Copias de seguridad → Programación |
| Recuperación (*catch-up*) | Si el PC estaba apagado a la hora programada, en cuanto vuelva a correr | Automático |
| **Con la app cerrada** | Windows abre CashFlow sin ventana cada hora y hace el respaldo solo si toca | Ajustes → Copias de seguridad → *Backup con la app cerrada* → Activar |
| Manual | Cuando alguien pulsa *Hacer backup ahora* | Ajustes → Copias de seguridad |
| Previo a importación o restauración | Antes de importar inventario o restaurar | Automático; si falla, la operación se cancela |

- La app y la tarea programada nunca hacen dos respaldos a la vez: comparten un bloqueo en
  PostgreSQL. Si uno está en curso, el otro se omite y lo registra en el log.
- La tarea programada corre como el usuario de Windows actual, solo con su sesión iniciada,
  para poder leer la contraseña de cifrado del Administrador de credenciales.
- Archivos: `Documentos\CashFlow-Backups` (o la carpeta elegida en Ajustes):
  `cashflow_AAAA-MM-DD_HHMMSS.dump` (sin cifrar) o `.dump.enc` (AES-256).
- Registro: `%LOCALAPPDATA%\CashFlow\logs\cashflow.AAAA-MM-DD.log` (se guardan 14 días).
  Cada ejecución de la tarea deja líneas *Tarea programada de backup: …*.

> **La contraseña de cifrado no se puede recuperar.** Sin ella, un `.dump.enc` es
> inservible. Guárdala fuera del PC (por ejemplo, en un sobre cerrado o un gestor de
> contraseñas del dueño).

## 2. Restaurar en el mismo equipo (la app abre)

1. Ajustes → Copias de seguridad → **Restaurar desde un backup**.
2. Elige el archivo. Si es `.dump.enc`, escribe la contraseña de cifrado.
3. La app muestra la fecha del respaldo y cuántos registros trae (productos, ventas,
   clientes, etc.) frente a los actuales. Revísalo antes de confirmar.
4. Al confirmar, la app:
   - hace un **respaldo previo** de los datos actuales; si falla, no restaura. Única
     excepción: si el cifrado está activado pero falta la contraseña, no crea el archivo
     previo, avisa y conserva la base actual dentro de PostgreSQL como copia `pre_restore`;
   - restaura en una base temporal y la verifica;
   - solo si todo salió bien, la intercambia por la base en uso y se reinicia.
5. Tras el reinicio, inicia sesión con un usuario **del respaldo** (los usuarios y
   contraseñas viajan en el respaldo). Si el respaldo es anterior a la existencia de
   usuarios, la app pedirá crear el administrador.

Si algo falla a mitad, al arrancar la app detecta el estado incompleto, recupera la base
anterior y muestra un aviso.

## 3. Restaurar en un equipo nuevo

1. Instala CashFlow POS según `docs/INSTALACION-EN-TIENDA.md`. No hay que instalar
   PostgreSQL: viene dentro del programa.
2. En la pantalla de licencia: **Restaurar datos desde un backup** y sigue el paso 2.
   Esta opción solo está disponible mientras no exista ningún usuario, para que nadie pueda
   reemplazar los datos de una instalación en uso sin iniciar sesión.
3. Importa la licencia del equipo nuevo (la licencia no viaja en el respaldo).
4. Inicia sesión con un usuario del respaldo.
5. Vuelve a activar *Backup con la app cerrada* y revisa la contraseña de cifrado en este
   equipo (Ajustes → Copias de seguridad).
6. **Los celulares hay que vincularlos de nuevo.** Las claves del relé se guardan en Windows, no
   en el respaldo: en *Sincronización* quita la conexión, registra este PC (puede pedir el código
   de instalación del relé: tenlo guardado fuera del equipo) y vincula cada celular.

## 4. Restaurar a mano (la app no arranca)

1. Si el archivo es `.dump.enc`, descífralo con el propio programa de CashFlow, desde CMD:

   ```bat
   set CASHFLOW_BACKUP_PASSWORD=TU_CONTRASEÑA_DE_CIFRADO
   "%LOCALAPPDATA%\CashFlow POS\pos.exe" --decrypt-backup "cashflow_2026-12-13_080000.dump.enc" "recuperado.dump"
   set CASHFLOW_BACKUP_PASSWORD=
   ```

   La contraseña va en una variable de entorno (no como argumento) para que no quede en el
   historial. Si es incorrecta no se crea ningún archivo. Nunca sobrescribe un archivo
   existente.

   Con la base incluida (la normal) no hay `createdb` ni usuario `postgres`: lo más simple es
   instalar CashFlow en otro equipo y usar *Restaurar datos desde un backup* (paso 3). Lo que
   sigue es solo para quien usa un PostgreSQL instalado aparte.

2. Restaura el `.dump` en una base nueva (ajusta la versión de PostgreSQL):

   ```bat
   "C:\Program Files\PostgreSQL\18\bin\createdb.exe" -U postgres pos_db_recuperada
   "C:\Program Files\PostgreSQL\18\bin\pg_restore.exe" -U postgres --no-owner --no-privileges -d pos_db_recuperada "recuperado.dump"
   ```

3. Cambia `DATABASE_URL` en `%APPDATA%\com.toonk.pos\.env` para que apunte a
   `pos_db_recuperada` y abre la app. Al arrancar aplica las migraciones que falten.

## 5. Ensayo de restauración (hacerlo cada mes)

Un respaldo que nunca se restauró no está comprobado. Una vez al mes, y siempre después de
cambiar de versión:

1. Toma el respaldo más reciente de la carpeta de respaldos.
2. En **otro equipo** (o en otra base del mismo PostgreSQL, con el paso 4), restáuralo.
3. Comprueba: inicio de sesión, número de productos y ventas del último día, un informe de
   ventas y la auditoría del último día.
4. Anota en la bitácora del cliente: fecha, archivo usado, quién lo hizo y resultado.

Pruebas automáticas que respaldan este procedimiento (se ejecutan en CI, en el paso
*Pruebas críticas*):

- `src-tauri/tests/backup_restore.rs`: ensayo de punta a punta con el código de la app.
  Respalda con pg_dump, agrega datos, revisa el archivo, restaura (base temporal, respaldo
  previo, intercambio) y comprueba que solo quedan los datos del respaldo y que la
  restauración quedó en la auditoría. Necesita PostgreSQL con permiso para crear bases.
- `src-tauri/tests/decrypt_backup_cli.rs`: descifrado manual (sin base de datos).
- Pruebas de `modules/backup/restore.rs`: recuperación si el intercambio falla a mitad y
  limpieza de bases temporales.

## Después de restaurar: las jornadas recientes

El relé recuerda lo que el PC ya había recibido y el celular no lo vuelve a mandar solo. En cada celular, comparte
desde el historial las jornadas posteriores a la fecha del respaldo e impórtalas a mano.
