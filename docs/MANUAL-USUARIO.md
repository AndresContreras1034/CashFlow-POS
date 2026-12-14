# Manual de usuario — CashFlow POS en el computador

Para quien administra el negocio. El computador **no vende ni lleva caja**: las
ventas las hacen los vendedores con el celular, y aquí se reciben, se revisan y se
administran el inventario, los clientes, las deudas y los informes.

> Este manual describe la versión que viene después de la 0.1.3. **Las pantallas
> todavía no se han probado con la app abierta**; si algo no coincide, anótalo.
> El celular tiene su propio manual.

## 1. La primera vez

1. **Licencia.** Aparece *Activa CashFlow POS*. Pulsa **Copiar** junto al
   *Identificador de instalación*, envíalo a quien emite tu licencia y luego pulsa
   **Importar archivo de licencia**.
2. **Administrador.** En *Crea el administrador* escribe usuario, nombre y la
   contraseña dos veces (mínimo 8 caracteres) y pulsa **Crear administrador y
   entrar**.
3. **Respaldos.** Antes de cargar datos, configura la copia de seguridad (§9).

Si vienes de otro equipo, pulsa primero **Restaurar datos desde un backup** en la
pantalla de licencia, y después importa la licencia.

La sesión se cierra sola tras **30 minutos** sin actividad.

## 2. El menú

| Sección | Para qué sirve |
|---|---|
| Inventario | Productos, categorías y existencias |
| Historial ventas | Ventas recibidas: consultar, anular, reimprimir |
| Clientes | Directorio, mapa y zonas |
| Deudas | Lo que hay por pagar o cobrar |
| Proveedores | Directorio y reposición de stock |
| Trabajadores | Jornadas del celular, equipo y rutas |
| Reportes | Informes del negocio |
| Auditoría | Quién hizo qué y cuándo |
| Ajustes | Negocio, usuarios, respaldos y actualizaciones |
| Capacitación | Ayuda para aprender a usar la app |

## 3. Cada día: recibir las jornadas

En **Trabajadores → Recepción de jornadas**:

1. Arrastra los archivos que envían los vendedores, o haz clic para elegirlos.
   Puedes cargar varios, de cualquier fecha; los repetidos no se duplican.
2. En **Revisa antes de agregar** mira cada archivo: vendedor, día, visitas,
   total, avisos y cómo quedará el inventario.
3. Pulsa **Agregar N jornada(s)**. El botón no se activa mientras alguna firma
   no se acepte.

### Vincular un celular (solo la primera vez)

Los celulares firman sus jornadas. La primera vez aparece el botón **Vincular este
celular (huella …)**. Compara esa huella con la que muestra el celular en
*Cerrar jornada* y vincúlalo solo si son iguales.

- Cada vendedor puede tener un solo celular vinculado.
- Si reinstalan la app, o el vendedor cambia de celular, el PC dirá que la firma no
  corresponde a la clave vinculada. **Todavía no pulses *Revocar*:** en esta
  versión, después de revocar no vuelve a aparecer el botón para vincular, y las
  jornadas firmadas de ese vendedor quedan rechazadas. Avisa a soporte.
- **Exigir firma en todas las jornadas:** actívalo solo cuando todos los celulares
  tengan la app que firma; desde entonces los archivos sin firma se rechazan.

### Revisar el resultado

- **Seguimiento por día:** los últimos 10 días de cada vendedor. Toca un día
  recibido para ver su recorrido y ventas.
- **Pendientes:** días sin archivo (los domingos no cuentan). Pide el archivo, o
  pulsa **No trabajó**. Para deshacerlo, toca ese día en el seguimiento.
- **Precios distintos a los de referencia:** la venta se guardó; comprueba que ese
  precio estaba autorizado.
- **Registro de recepción:** qué archivo entró y cuándo.

### Devolver el inventario al celular

En **Enviar inventario** pulsa **Descargar inventario (JSON)** y envía el archivo al
vendedor. Si faltan jornadas, el stock real puede ser menor que el que sale.

## 4. Equipo, tiendas y ventas por día

- **Equipo:** **＋ Crear trabajador** (**ID**, nombre y cargo) o **Editar**, donde
  también se puede dar de baja. El ID no se cambia después y debe ser
  **exactamente** el que usa el celular. Un vendedor nuevo también se registra solo
  al recibir su primera jornada.
- **Tiendas y rutas:** las tiendas son los clientes. Elige el **Vendedor encargado**
  de cada una; **Abrir en Google Maps** aparece si la tienda tiene ubicación.
- **Ventas por día:** toca un día de la gráfica para ver lo vendido, las tiendas
  visitadas, los productos más vendidos, las formas de pago y las facturas en PDF.
  Para ver el recorrido, toca además el nombre de una persona.

## 5. Inventario

- **+ Nuevo producto** lo crea. Al abrir un producto, cada variante tiene
  **Entrada** (llegó mercancía), **Salida** (sacar unidades) y **Ajuste** (corregir
  la cantidad).
- **Categorías** para organizarlos.
- **Importar desde Excel** y **Exportar a Excel** para trabajar con muchos a la vez.
- En esta versión no hay toma de inventario (conteo) en el menú: las diferencias se
  corrigen con **Ajuste**.

El código de barras de cada producto es el que une el celular con el computador.

## 6. Historial de ventas

Filtra por fecha, estado, número de venta, método de pago o cliente y pulsa
**Filtrar**. Abre una venta para ver el detalle, **Descargar factura PDF**,
**Reimprimir (COPIA)** el ticket o usar **Anular / devolver** (elige la operación y
escribe el motivo). El PDF y la anulación son solo para ventas completadas.

## 7. Clientes, deudas y proveedores

- **Clientes:** *Nuevo cliente*, directorio con filtros y **Mapa y zonas**.
- **Deudas:** *Nueva deuda* para registrar una obligación y llevar sus pagos.
- **Proveedores:** pestañas **Directorio**, **Para llamar** y **Compras**, con
  filtro por prioridad.

## 8. Reportes y auditoría

**Reportes** tiene las pestañas Resumen, Productos, Inventario, Obligaciones y
Trabajadores, con filtros por período. **Auditoría** muestra cada cambio con su
autor; *Ver solo fallidos* sirve para revisar problemas.

## 9. Copias de seguridad

En **Ajustes → Copias de seguridad**:

1. En **Cifrado**, escribe la **contraseña de cifrado**, pulsa **Guardar** y
   **anótala fuera del computador**. Sin ella el respaldo no se puede abrir y no hay
   forma de recuperarla.
2. En **Programación** y **Destino y retención** elige hora, días y carpeta, y pulsa
   **Guardar ajustes de backup**.
3. En **Backup con la app cerrada** pulsa **Activar**.
4. En **Copia fuera del equipo** elige una carpeta (USB, red, OneDrive o Google
   Drive) con **Examinar…** y pulsa **Guardar carpeta**.
5. Pulsa **Hacer backup ahora** y comprueba que aparece en el **Historial**.

Para recuperar: **Restaurar desde un backup…**, elige el archivo y escribe la
contraseña si la pide. La app muestra cuántos registros trae y cuántos hay ahora;
escribe **RESTAURAR** y pulsa **Restaurar**. Antes intenta guardar una copia de lo
actual y al terminar se reinicia. Detalle en [`RESTAURACION.md`](RESTAURACION.md).

## 10. Problemas frecuentes

| Lo que pasa | Qué hacer |
|---|---|
| *El alquiler venció* o *Licencia no válida* | Pide la renovación y pulsa **Importar archivo de licencia** |
| La jornada dice que el celular no está vinculado | Compara la huella y vincúlalo (§3) |
| *La firma no corresponde a la clave vinculada* | No importes el archivo ni revoques todavía (§3); avisa a soporte |
| Ventas rechazadas porque falta un producto | Crea el producto con el mismo código de barras y vuelve a cargar el mismo archivo |
| Ventas rechazadas por *Stock insuficiente* | Registra la entrada que faltaba y vuelve a cargar el mismo archivo |
| Un producto queda en negativo (si lo permite) | Registra la entrada que faltaba o haz un ajuste |
| Se cerró la sesión sola | Vuelve a entrar; ocurre a los 30 minutos sin actividad |

Contacto de soporte: 301 224 9460.
