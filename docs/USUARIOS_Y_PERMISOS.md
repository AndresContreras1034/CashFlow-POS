# Usuarios, roles y permisos

Quién puede hacer qué en el escritorio y cómo se protege. Los valores (largo del PIN,
tiempos de bloqueo e inactividad, qué hace cada rol) son decisiones por defecto: cualquiera
se puede cambiar.

## Cómo funciona

- **Entrada:** cada persona elige su nombre y escribe su **PIN de 4 a 8 dígitos**.
  No se aceptan PIN triviales (`1111`, `1234`, `4321`…).
- **Primer arranque:** si la base no tiene usuarios, la app pide crear el primer
  **administrador**. Desde esa pantalla también se puede restaurar un backup de otro equipo.
- **Bloqueo:** después de **5 PIN incorrectos seguidos**, el usuario queda bloqueado
  **5 minutos**. Un administrador puede levantar el bloqueo restableciendo el PIN.
- **Cierre automático:** la sesión se cierra tras **15 minutos sin actividad**
  (`IDLE_LOGOUT_MINUTES` en `src/context/AuthContext.tsx`).
- **PIN guardado con Argon2id**; nunca en claro.
- **Usuarios:** no se borran, se desactivan, para que la auditoría siga apuntando a alguien
  real. No se puede desactivar el propio usuario ni dejar el sistema sin un administrador activo.

## Roles

Cada rol puede todo lo del anterior.

| Rol | Puede |
|---|---|
| **Cajero** | Vender, imprimir tickets, abrir y cerrar su caja, crear y editar clientes, crear deudas y registrar abonos, consultar inventario, contar en una toma de inventario, imprimir etiquetas |
| **Supervisor** | Anular ventas, deudas y abonos; registrar entradas y salidas de dinero de la caja; crear y editar productos; mover stock; importar inventario; iniciar, aplicar y cancelar tomas de inventario; proveedores y compras; reportes; asesor de IA; ver la auditoría; backup manual; importar jornadas de vendedores; exportar diagnóstico |
| **Administrador** | Ajustes del negocio, usuarios, configuración y restauración de backups, conexión a la base, actualizaciones, licencia de IA, modo desarrollador |

La tabla exacta, comando por comando, está en
`src-tauri/src/modules/auth/permissions.rs`.

## Autorización de supervisor

Cuando un cajero intenta algo de supervisor (por ejemplo anular una venta), aparece un cuadro
donde un supervisor o administrador elige su nombre y escribe su PIN. Eso permite **una sola
ejecución de ese comando**, válida durante **60 segundos**. En la auditoría queda quién
autorizó, a quién y qué comando.

Las consultas (`get_`, `list_`, `search_`…) no abren el cuadro: si un cajero no puede ver un
dato, simplemente recibe el aviso.

## Dónde se aplica la seguridad

- **En el backend, antes de ejecutar cada comando.** `desktop.rs` envuelve el
  `invoke_handler` y consulta la tabla de permisos con la sesión que guarda Rust. El frontend
  no puede inventarse un usuario ni un rol.
- **Cualquier comando nuevo que no se agregue a la tabla queda solo para administradores.**
  La prueba `every_registered_command_has_an_explicit_rule` falla si falta alguno.
- **El autor de cada operación** (`created_by`, `voided_by`, `actor`…) se toma de la sesión
  en los 42 puntos donde llega desde el frontend; lo que mande el cliente se descarta.
- El menú y las rutas del frontend ocultan las secciones que el rol no puede usar. Es solo
  comodidad: la protección real es la del backend.

## Sin base de datos (modo configuración)

Si la base no está lista, la aplicación abre el asistente de conexión y **solo** acepta
sus comandos y el diagnóstico. Sin sesión:

- **Instalación nueva** (nunca hubo base): se puede crear o conectar la base.
- **Base ya configurada pero caída:** se puede probar la conexión y exportar el
  diagnóstico, pero **no cambiar la conexión**. Así nadie puede apuntar la caja a otro
  servidor aprovechando una caída. Para cambiarla hace falta un administrador con sesión
  (Ajustes → Conexión y soporte) o que un técnico borre `connection.json`.

Mientras la base no tenga usuarios, también se puede **restaurar un backup** sin sesión
(equipo nuevo tras una falla). En cuanto existe un usuario, restaurar exige ser administrador.

## Fuera de alcance (por ahora)

- **App del celular (rutas comerciales):** no tiene usuarios; el vendedor se identifica
  con su propio flujo. Las ventas que llegan del celular se importan con el rol supervisor.
- **Separar el rol de PostgreSQL** de migraciones del de operación diaria (hallazgo "bajo"
  de la auditoría). Mitigado: la clave del usuario de la aplicación es aleatoria, nadie la
  conoce y vive en el Administrador de credenciales; cada caja adicional tiene su propio
  usuario.
- **Varias sesiones simultáneas** en el mismo equipo: hay una sola ventana y una sola sesión.
