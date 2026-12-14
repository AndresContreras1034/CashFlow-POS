# Prueba piloto: celular y computador

Sigue los pasos en orden. Si algo no se ve como dice **Debe verse**, anótalo con la hora y una captura, y no sigas con ese paso.

Necesitas un celular Android (versión 7 o posterior), el computador con la versión nueva de CashFlow POS y una forma de pasar archivos entre los dos: cable, correo, Drive o WhatsApp.

Usa datos de prueba o una ruta corta. La aplicación de esta prueba está firmada con una clave provisional: lee **Cuando llegue la aplicación definitiva** antes de vender de verdad.

## Preparar en el computador

1. En **Ajustes → Negocio** revisa el nombre, el teléfono y el correo. **Debe verse:** los datos que quieres en las facturas. El teléfono es opcional.
2. En **Trabajadores**, crea el vendedor o revisa su ID. **Debe verse:** su tarjeta.
3. En la tarjeta pulsa **Generar archivo de configuración**. **Debe verse:** un archivo `Configuracion_fecha_vendedor.json`.
4. En **Trabajadores → Recepción de jornadas**, en **Enviar inventario**, pulsa **Descargar inventario (JSON)**. **Debe verse:** un archivo `Inventario_fecha_hora_negocio.json`.
5. Pasa los dos archivos al celular.

Los productos sin código de barras no van en el inventario.

## Instalar en el celular

1. Pasa al celular el archivo `CashFlow-POS-celular-prueba-arm64.apk`.
2. Ábrelo desde **Archivos**. Si Android lo pide, permite **Instalar apps desconocidas** para esa aplicación. **Debe verse:** **CashFlow POS** instalada.
3. Si Play Protect avisa que no conoce la aplicación, es por la firma provisional.

## Cargar la configuración

1. Abre la aplicación y toca **Cargar archivo de configuración**. **Debe verse:** **Revisa tus datos** con el negocio, el teléfono si lo escribiste, tu nombre y tu ID.
2. Toca **Son correctos, guardar** (si no lo ves, desliza hacia arriba). **Debe verse:** **Hola** y tu nombre.
3. En la bienvenida toca **Más tarde**.
4. Toca **Jornada**, **Elegir archivo de inventario** y escoge el inventario. **Debe verse:** **Inventario del (fecha) aplicado a (número) producto(s).**
5. Toca **Inventario**. **Debe verse:** los productos con las mismas existencias que en el computador.

## Vender

1. Toca **Visitas**, **+ Crear tienda**, llena los datos, toca el mapa y **Crear y asignar a mi ruta**. **Debe verse:** **se creó y quedó asignada a tu ruta**. El mapa necesita internet.
2. Toca **Vender**, escoge la tienda, toca dos productos y **Ver carrito**.
3. Toca **Llenar con el total** y **Confirmar venta**. **Debe verse:** **Venta #1 registrada correctamente**.
4. Haz una segunda venta y anota el total de las dos.
5. Toca **Historial**, abre una venta y toca **Descargar factura PDF**. **Debe verse:** **Factura PDF guardada**. Abre el PDF: nombre y teléfono del negocio correctos; sin teléfono en Ajustes, no sale la línea **TEL**.
6. En **Visitas** guarda un informe de una tienda. **Debe verse:** **Informe guardado**.

## Cerrar la jornada y compartir

1. Toca **Jornada**. **Debe verse:** el número de ventas, el total que anotaste y los informes.
2. Toca **Cerrar jornada y guardar** y **Guardar**. **Debe verse:** **Se guardó Jornada_fecha_hora_tu-nombre.json**.
3. Toca **Compartir la última jornada** y envíala al computador. **Debe verse:** el menú de Android con el archivo adjunto.

## Importar y vincular en el computador

1. En **Trabajadores → Recepción de jornadas**, carga el archivo. **Debe verse:** **Revisa antes de agregar** con el vendedor, el día y el total.
2. En el celular, en la tarjeta **Cerrar jornada**, busca **Huella de este celular**.
3. Si es **igual** a la del computador, pulsa **Vincular este celular**. **Debe verse:** el botón **Agregar** activo. Si no es igual, no importes.
4. Pulsa **Agregar 1 jornada(s)**. **Debe verse:** cuántas ventas se guardaron y nada en **Ventas por resolver**.

## Comparar totales

1. En el computador, en **Trabajadores → Ventas por día**, escoge el vendedor y el día. **Debe verse:** el mismo número de ventas y el mismo total del celular.
2. En **Inventario**, revisa los dos productos vendidos. **Debe verse:** las existencias bajaron lo que vendiste.
3. Descarga el inventario otra vez y cárgalo en el celular. **Debe verse:** en **Jornada → Ver jornadas**, la jornada ya no dice **Sin confirmar**.
4. Carga de nuevo el mismo archivo de jornada en el computador. **Debe verse:** **Ya estaba**: no se duplica.

## Respaldar y restaurar

Hazlo al final: borra los datos del celular.

1. En **Jornada**, toca **Guardar respaldo** y guárdalo en **Descargas**. **Debe verse:** **Respaldo guardado** y un archivo `Respaldo_fecha_hora_tu-nombre.json.gz`.
2. Copia ese archivo fuera del celular. No lo abras ni le cambies el nombre.
3. En los ajustes de Android: **Aplicaciones → CashFlow POS → Almacenamiento → Borrar datos**.
4. Abre la aplicación y carga **el mismo archivo de configuración**.
5. Toca **Jornada**, **Restaurar en un celular nuevo**, escoge el respaldo y acepta. **Debe verse:** **Listo: se recuperaron (número) venta(s)**, con el mismo número de antes.
6. Revisa **Historial** con **Todo**: las ventas y sus totales son los mismos.
7. La huella cambió. Para volver a enviar jornadas, en el computador pulsa **Revocar** en **Celulares vinculados** y vincula la huella nueva.

## Cuando llegue la aplicación definitiva

Esta aplicación está firmada con la clave de depuración del computador donde se armó. La definitiva tendrá otra clave, y Android **no deja instalarla encima**: habrá que **desinstalar esta, y eso borra ventas y jornadas del celular**.

Antes de desinstalar:

1. Cierra la jornada, envíala y confirma que entró en el computador.
2. Guarda un respaldo y copia el `.json.gz` fuera del celular.
3. Desinstala, instala la definitiva, carga la configuración y restaura el respaldo.
4. En el computador, revoca la huella anterior y vincula la nueva.

## Qué anotar

Tabla: Resultado de la prueba

| Dato | Anota |
|---|---|
| Marca, modelo y versión de Android | |
| Tiempo en abrir la aplicación | |
| Ventas y total: celular y computador | |
| Textos cortados o botones que no se alcanzan | |
| Si el respaldo se pudo adjuntar y restaurar | |
