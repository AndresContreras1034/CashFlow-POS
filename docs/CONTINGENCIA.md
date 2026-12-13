# Plan de contingencia: el PC de la tienda falla

CashFlow POS funciona en un solo equipo con PostgreSQL. Si ese equipo se daña,
la tienda no puede vender en el sistema hasta montarlo en otro PC. Este plan
busca que eso tome **menos de una hora** y que se pierda **como máximo un día**
de datos.

## Antes de que pase (configurarlo el primer día)

1. **Backup automático diario** en *Ajustes → Backup*, con cifrado y una
   contraseña de cifrado que el dueño guarde fuera del PC (gestor de
   contraseñas o papel en un lugar seguro). **Sin esa contraseña, los backups
   cifrados no se pueden restaurar.**
2. **Que el backup salga del PC:**
   - Carpeta de backups dentro de una carpeta sincronizada (OneDrive, Google
     Drive para escritorio, Dropbox), y/o
   - Envío por correo a uno o más destinatarios (hasta ~18 MB por backup).
   Un backup que solo vive en el mismo disco no protege contra un disco dañado.
3. **Guardar fuera del PC**: el instalador de CashFlow POS de la versión en
   uso, el instalador de PostgreSQL 18, el archivo de licencia y la clave del
   usuario `postgres` del equipo de reemplazo (se define al instalarlo).
4. **Simulacro una vez al mes** (15 minutos): en otro PC o una máquina
   virtual, restaurar el último backup siguiendo los pasos de abajo y revisar
   que aparezcan las ventas del día anterior. Un backup que nunca se ha
   restaurado no está probado.

El banner de backup avisa cuando pasan varios días sin un backup exitoso: no
lo ignoren.

## Cuando pasa

| Paso | Tiempo aprox. |
|---|---|
| 1. Solo si la tienda tenía varias cajas: en el PC de reemplazo, instalar PostgreSQL 18 (anotar la clave de `postgres`) | 10 min |
| 2. Instalar CashFlow POS (la misma versión o una más nueva) | 3 min |
| 3. Pantalla **Conecta la base de datos** → *Base incluida* (una caja) o *Crear la base* (varias) | 2 min |
| 4. En la pantalla de licencia → **Restaurar datos desde un backup**: elegir el último backup y escribir la contraseña de cifrado | 5–15 min |
| 5. Importar el archivo de licencia (pedir uno nuevo para este equipo si hace falta: el identificador de instalación cambia) | 5 min |
| 6. Entrar con un usuario administrador (los usuarios y PIN vienen en el backup) y hacer una venta de prueba | 5 min |

Mientras tanto, registrar las ventas en papel (fecha, productos, total, medio
de pago) para ingresarlas al volver.

### Lo que se pierde

- Las ventas hechas **después del último backup**. Con backup diario, como
  máximo las de ese día: se reingresan desde el papel o los tickets.
- Las ventas de los vendedores de ruta **no** se pierden: siguen en sus
  celulares (y en sus respaldos) y se importan con normalidad, sin duplicarse.

## Si lo que falla es PostgreSQL, no el PC

Al abrir CashFlow POS aparece la pantalla de conexión con el motivo.

Con la **base incluida**, el mensaje trae las últimas líneas del registro del
servidor; ver [BASE_INCLUIDA.md](BASE_INCLUIDA.md#problemas).

Con PostgreSQL instalado aparte, lo más común es que el servicio esté detenido: *Servicios de Windows →
postgresql-x64-18 → Iniciar*. Si no se resuelve, usar **Exportar diagnóstico**
en esa pantalla y enviar el `.zip` a soporte.

Por seguridad, si la base ya estaba configurada, esa pantalla **no deja
cambiar la conexión** sin sesión. Para apuntar el equipo a otro servidor, un
técnico borra `%APPDATA%\com.toonk.pos\connection.json` y vuelve a abrir la app.
