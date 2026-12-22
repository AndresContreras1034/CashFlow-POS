# Prueba piloto: celular y computador

Sigue los pasos en orden. Si algo no se ve como dice **Debe verse**, anótalo con la hora y una captura, y no sigas con ese paso.

Necesitas un celular Android (versión 7 o posterior), el computador con la versión nueva de CashFlow POS y conexión directa con Drive (internet en los dos). Sin Drive, un cable, correo o WhatsApp sirven como respaldo.

Usa datos de prueba o una ruta corta. La aplicación de esta prueba está firmada con una clave provisional: lee **Cuando llegue la aplicación definitiva** antes de vender de verdad.

## Preparar en el computador

1. En el computador, en **Ajustes → Negocio**, revisa el nombre, el teléfono y el correo. **Debe verse:** los datos que quieres en las facturas. El teléfono es opcional.
2. En **Trabajadores**, crea el vendedor o revisa su ID. **Debe verse:** su tarjeta.
3. En **Trabajadores → Recepción de jornadas**, en el panel de Drive, comprueba que el PC esté conectado con Drive y pulsa **Sincronizar ahora**. **Debe verse:** el estado de Drive sin errores. El inventario se publica a los celulares por Drive; no hay que pasar archivos.
4. Ten a mano el **código de conexión** (`URL#CLAVE`) que te dio el administrador.

Solo si Drive falla: en la tarjeta del vendedor, **Generar archivo de configuración**, y en **Trabajadores → Recepción de jornadas → Enviar inventario**, **Descargar inventario (JSON)**; pásalos al celular.

Los productos sin código de barras no van en el inventario.

## Instalar en el celular

1. Pasa al celular el archivo `CashFlow-POS-celular-prueba-arm64.apk`.
2. Ábrelo desde **Archivos**. Si Android lo pide, permite **Instalar apps desconocidas** para esa aplicación. **Debe verse:** **CashFlow POS** instalada.
3. Si Play Protect avisa que no conoce la aplicación, es por la firma provisional.

## Registrar el celular

1. Abre la aplicación. **Debe verse:** **Configura tu celular**.
2. Escribe tu nombre completo, igual que en el computador, pega el código de conexión si lo pide y toca **Conectar con Drive**. **Debe verse:** que entra y te pide crear un PIN de cuatro números.
3. Crea el PIN. En la bienvenida toca **Más tarde**. **Debe verse:** **Hola** y tu nombre.
4. Toca **Hoy**. **Debe verse:** la tarjeta **Sincronización con Drive** con el inventario aplicado y la hora de la última revisión.
5. Toca **Inventario**. **Debe verse:** los productos con las mismas existencias que en el computador.

(Alternativa sin Drive: **Tengo un archivo de configuración** y, en **Hoy → Sin conexión con Drive**, **Cargar inventario desde un archivo**.)

## Vender

1. Toca **Visitas**, **+ Crear tienda**, llena los datos, toca el mapa y **Crear y asignar a mi ruta**. **Debe verse:** **se creó y quedó asignada a tu ruta**. El mapa necesita internet.
2. Toca **Vender**, escoge la tienda, toca dos productos y **Ver carrito**.
3. Toca **Llenar con el total** y **Confirmar venta**. **Debe verse:** **Venta #1 registrada correctamente**.
4. Haz una segunda venta y anota el total de las dos.
5. Toca **Historial**, abre una venta y toca **Descargar factura PDF**. **Debe verse:** **Factura PDF guardada**. Abre el PDF: nombre y teléfono del negocio correctos; sin teléfono en Ajustes del PC, no sale la línea **TEL**.
6. En **Visitas** guarda un informe de una tienda. **Debe verse:** **Informe guardado**.

## Comprobar que se envía solo

No hay que cerrar la jornada ni guardar archivos.

1. Toca **Hoy**. **Debe verse:** **Vendido hoy** con el total que anotaste y **Se envía solo**; el punto de estado en **Sincronizado** (o unos segundos después de **Sincronizar ahora**) y **Pendientes por subir: 0**.
2. En el computador, con la aplicación abierta, espera hasta un minuto (revisa Drive cada 30 segundos). **Debe verse:** el aviso **Llegaron (número) venta(s) del celular y ya están guardadas.**
3. Si el computador no reconoce el celular, pide **Aceptar este celular**: compara la huella y acéptalo solo si es de tu vendedor. En el celular puede verse **El PC rechazó la jornada** hasta que lo aceptes; luego toca **Reenviar**.
4. Prueba sin red: pon el celular en modo avión, haz una venta y mira que **Hoy** muestre pendientes; apaga el modo avión. **Debe verse:** que sube sola y el computador la recibe una sola vez.

## Comparar totales

1. En el computador, en **Trabajadores → Ventas por día**, escoge el vendedor y el día. **Debe verse:** el mismo número de ventas y el mismo total del celular.
2. En **Inventario**, revisa los dos productos vendidos. **Debe verse:** las existencias bajaron lo que vendiste.
3. En el computador pulsa **Sincronizar ahora** (panel de Drive); en el celular toca **Sincronizar ahora**. **Debe verse:** el inventario nuevo aplicado, sin descontar dos veces lo vendido.
4. Si cargas a mano el mismo archivo de jornada en **Recepción de jornadas** (solo en la prueba de **Sin conexión con Drive**), **Debe verse:** **Ya estaba**: no se duplica.

## Respaldar y restaurar

Hazlo al final: borra los datos del celular.

1. En **Hoy**, toca **Guardar respaldo** y guárdalo en **Descargas**. **Debe verse:** **Respaldo guardado** y un archivo `Respaldo_fecha_hora_tu-nombre.json.gz`.
2. Copia ese archivo fuera del celular. No lo abras ni le cambies el nombre.
3. En los ajustes de Android: **Aplicaciones → CashFlow POS → Almacenamiento → Borrar datos**.
4. Abre la aplicación y carga **el mismo archivo de configuración**.
5. Toca **Hoy**, **Restaurar en un celular nuevo**, escoge el respaldo y acepta. **Debe verse:** **Listo: se recuperaron (número) venta(s)**, con el mismo número de antes.
6. Revisa **Historial** con **Todo**: las ventas y sus totales son los mismos.
7. Si el computador no reconoce el celular restaurado, acepta el aviso **Aceptar este celular** (si lo pide).

## Cuando llegue la aplicación definitiva

Esta aplicación está firmada con la clave de depuración del computador donde se armó. La definitiva tendrá otra clave, y Android **no deja instalarla encima**: habrá que **desinstalar esta, y eso borra ventas y jornadas del celular**.

Antes de desinstalar:

1. Sincroniza (**Hoy → Sincronizar ahora**) y confirma que lo vendido entró en el computador.
2. Guarda un respaldo y copia el `.json.gz` fuera del celular.
3. Desinstala, instala la definitiva, carga la configuración y restaura el respaldo.
4. En el computador, acepta el celular nuevo si lo pide.

## Qué anotar

Tabla: Resultado de la prueba

| Dato | Anota |
|---|---|
| Marca, modelo y versión de Android | |
| Tiempo en abrir la aplicación | |
| Ventas y total: celular y computador | |
| Textos cortados o botones que no se alcanzan | |
| Si el respaldo se pudo adjuntar y restaurar | |
| Segundos desde la venta hasta verla en el computador | |
