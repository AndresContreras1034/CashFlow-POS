# Manual del vendedor de la aplicación móvil CashFlow POS

## Acerca de este manual

Este manual es para vendedores de ruta. La aplicación sirve para vender en las tiendas, anotar las visitas, llevar las existencias que carga cada vendedor y entregar el trabajo del día al administrador. Funciona sin internet.

Describe la versión del 20 de diciembre de 2026. La mayor parte de la aplicación **no se ha probado todavía en un celular real**; la sincronización con Drive se probó desde un computador. Las funciones marcadas con *Sin probar:* se describen según lo que hace el programa: si algo no sale como dice, avisa al administrador.

Los textos en **negrita** son los que aparecen en la pantalla. Los valores de los ejemplos son inventados.

### Lo más importante

1. Regístrate con tu **nombre completo, igual que lo tiene el administrador**. De eso dependen tus tiendas.
2. Antes de salir, abre **Jornada** con internet y toca **Sincronizar ahora**.
3. Antes de confirmar una venta, revisa la tienda.
4. Al terminar el día, cierra la jornada con internet y revisa que no quede nada pendiente por subir.
5. No desinstales la aplicación ni borres sus datos sin hablar con el administrador.

### Lo que la aplicación no hace

Tabla: Funciones que el vendedor no tiene en el celular

| Función | Qué hacer en su lugar |
|---|---|
| Dar descuentos | Consulta al administrador antes de vender |
| Anular o devolver una venta | Anota el número de la venta y avísale al administrador |
| Ventas de cortesía | Requieren autorización del responsable |
| Imprimir tiquetes | Saca la factura en PDF desde **Historial** |
| Elegir o registrar el cliente de una venta | La venta queda como **Consumidor final** |
| Cambiar precios o crear productos | Llegan con el inventario del administrador |
| Editar o borrar una tienda | Revisa bien los datos antes de crearla |
| Sincronizar con la aplicación cerrada | Ábrela con internet |

## Antes de empezar

### Qué necesitas

- La aplicación instalada en tu celular Android. No necesita la aplicación de Google Drive ni una cuenta de Google en el celular, así que sirve en celulares sin servicios de Google.
- Internet para registrarte y para enviar y recibir.
- Tu nombre completo tal como lo registró el administrador en el computador.
- El **código de conexión**, solo si la aplicación te lo pide. Lo entrega el administrador y es como una contraseña: no lo reenvíes.

### Cuándo se necesita internet

Tabla: Uso de internet según la tarea

| Tarea | Necesita internet |
|---|---|
| Vender, ver el inventario y el historial | No |
| Registrar visitas y cerrar la jornada | No |
| Registrarte la primera vez | Sí |
| Enviar la jornada y recibir inventario y tiendas | Sí |
| Ver el mapa de una tienda o la ruta en Google Maps | Sí |

## Primer uso

### Configurar el celular

1. La primera vez aparece **Configura tu celular**.
2. En **Tu nombre**, escribe tu nombre completo, igual que en el computador. No importan las tildes ni las mayúsculas.
3. Si aparece **Código de conexión**, pega el que te envió el administrador.
4. Toca **Conectar con Drive** y espera. Puede tardar un minuto.

Si el administrador ya te había creado, el celular toma tu identificación y con ella tus tiendas. Si no, te asigna una nueva (por ejemplo V001): avisa al administrador para que te asigne las tiendas a esa identificación.

También puedes tocar **Tengo un archivo de configuración** y escoger el que te mande el administrador.

Tabla: Errores al registrarte

| Mensaje | Qué hacer |
|---|---|
| **Sin conexión con Drive. Se reintentará.** | Revisa el internet y vuelve a tocar el botón |
| **El código de conexión no está completo.** | Cópialo entero |
| **La clave de conexión no es válida.** | Pide el código actual al administrador |
| **Drive no respondió como se esperaba.** | Avisa al administrador |

### Entrar con tu PIN

La aplicación no muestra nada hasta que entras. La primera vez, después de registrarte, **crea tu PIN** de cuatro números y repítelo. Desde entonces lo pide cada vez que abres la aplicación, y también si la dejaste más de cinco minutos en segundo plano.

Tras cinco intentos errados hay que esperar 30 segundos. Si olvidaste el PIN, toca **Olvidé mi PIN: cargar mi configuración** y escoge tu archivo de configuración; no se borra ninguna venta. Sin archivo, pide al administrador que lo autorice y luego toca **Olvidé mi PIN: ya lo autorizó el administrador**.

El PIN evita que otra persona abra la aplicación, pero no cifra los datos del celular.

### Las tiendas de tu ruta

Las tiendas que te asigna el administrador llegan solas con el inventario al sincronizar. Si tu ruta cambia, se agregan las nuevas y se quitan las que ya no son tuyas. Las que creaste en el celular se conservan.

Si no te aparecen y en **Jornada** dice que el PC no tiene un vendedor con tu identificación, escribe en **Nombre en el PC** tu nombre completo y toca **Usar este vendedor**. No dejará cambiar si tienes ventas que el computador todavía no ha recibido.

### La invitación a la capacitación

Después aparece **Bienvenido a CashFlow POS**.

- **Empezar capacitación** abre las lecciones.
- **Más tarde** cierra el aviso. Puedes abrir la capacitación desde **Inicio**.

## Sincronización con Drive

El celular envía y recibe por la carpeta de Drive del negocio. No tienes que abrir Drive ni escoger archivos. El computador no necesita estar prendido: lo que envías queda guardado hasta que lo prendan.

La aplicación sincroniza sola al abrirla, al volver el internet, al cerrar la jornada y cada hora mientras está abierta. Para hacerlo a mano entra a **Jornada** y, en **Sincronización con Drive**, toca **Sincronizar ahora**.

Tabla: Datos de la tarjeta Sincronización con Drive

| Dato | Qué significa |
|---|---|
| **Último guardado en Drive** | Cuándo subió tu último archivo |
| **Última revisión de la carpeta** | Cuándo buscó inventario nuevo |
| **Inventario aplicado** | El inventario que estás usando |
| **Pendientes por subir** | Jornadas que aún no han salido del celular |
| **Último aviso** | El motivo del último fallo |

El botón **Desconectar** y la opción **Si Drive falla** son solo para cuando lo indique el administrador.

## Cómo está organizada la aplicación

Arriba aparece el nombre del negocio con el texto **Portal de ruta**; al tocarlo vuelves a **Inicio**. A la derecha están tus iniciales. Abajo hay seis botones.

Tabla: Botones de la barra inferior

| Botón | Para qué sirve |
|---|---|
| **Inicio** | Resumen de lo pendiente y accesos rápidos |
| **Vender** | Registrar una venta |
| **Inventario** | Consultar productos, precios y existencias |
| **Historial** | Consultar ventas y guardar facturas |
| **Visitas** | Crear tiendas y anotar el resultado de una visita |
| **Jornada** | Cerrar el día, recibir inventario y hacer respaldos |

### La pantalla de inicio

Tabla: Elementos de la pantalla de inicio

| Elemento | Qué muestra o hace |
|---|---|
| **Hola, (tu nombre)** | Saludo con tu primer nombre |
| **Ventas por enviar** | Dinero de las ventas que todavía no has entregado |
| **venta(s)** e **informe(s)** | Cuántas ventas y visitas están pendientes |
| **+ Nueva venta** | Abre **Vender** |
| **Cerrar jornada** | Abre **Jornada**. Solo aparece si hay algo pendiente |
| **Tiendas en tu ruta** | Número de tiendas; al tocarlo abre **Mis tiendas** |
| **Visitas de hoy** | Informes de visita de hoy |
| **Registrar visita** | Abre **Visitas** |
| **Mis tiendas** | Ubicaciones y ruta del día |
| **Capacitación** | Lecciones y glosario |

Al final se lee tu nombre, tu cargo y tu ID.

Al abrir la aplicación, las cifras pueden tardar unos segundos en aparecer.

## Tiendas y ruta

Para vender necesitas al menos una tienda.

### Crear una tienda

1. Toca **Visitas**.
2. Toca **+ Crear tienda**. Para arrepentirte toca **Cancelar nueva tienda**.
3. Llena los campos.
4. Toca el mapa en el lugar donde está la tienda. Debajo aparecen las coordenadas.
5. Toca **Crear y asignar a mi ruta**.

Tabla: Campos de una tienda nueva

| Campo | Qué escribir | Límite |
|---|---|---|
| **Nombre** | Nombre con el que reconoces la tienda | 100 caracteres |
| **Dirección** | Dirección o señas para llegar | 160 caracteres |
| **Municipio** | Municipio; sirve para filtrar la lista | 80 caracteres |
| **Ubicación** | Punto marcado en el mapa. Dice **Ubicación sin marcar** hasta que lo toques | Obligatorio |

Al guardar aparece **(nombre) se creó y quedó asignada a tu ruta.**

Tabla: Errores al crear una tienda

| Mensaje | Qué hacer |
|---|---|
| **Completa el nombre, la dirección y el municipio.** | Llena los tres campos |
| **Marca la ubicación de la tienda en el mapa.** | Toca el mapa |
| **No se pudo guardar la tienda** | Revisa el espacio del celular y vuelve a intentar |

La tienda no se puede editar ni borrar después.

### Consultar tus tiendas

*Sin probar:* los filtros, el mapa y la ruta.

Entra por **Inicio** y toca **Mis tiendas**. Si no tienes tiendas aparece **Aún no tienes tiendas en tu ruta** y un botón **Ir a Visitas**.

Tabla: Elementos de la pantalla Mis tiendas

| Elemento | Qué significa |
|---|---|
| **(número) tiendas** | Total de tu ruta |
| **(n) de (m) atendidas hoy** | Tiendas con venta o informe de hoy, con su barra de avance |
| **Hacer ruta** | Abre la primera etapa del recorrido en Google Maps |
| **Ruta completa** | Lista de etapas; cada una tiene un botón **Abrir** |
| **Buscar tienda o municipio** | Filtra la lista al escribir |
| **Pendientes** | Muestra solo las que no has atendido hoy |
| **Todas** y los municipios | Filtran por municipio |
| **Mostrando (n) de (m)** | Cuántas tiendas deja ver el filtro |
| **Ver mapa** y **Ocultar** | Muestran u ocultan el mapa de esa tienda |

Google Maps en el celular admite cinco lugares por tramo. Si tienes más tiendas, abre las etapas en orden. Si no hay coincidencias aparece **No encontramos tiendas con esos filtros.**; toca **Limpiar búsqueda y filtros**. Si aparece **No se pudo crear la ruta. Revisa las coordenadas de las tiendas asignadas.**, avisa al administrador.

### Estados de una tienda

Tabla: Estados que puede mostrar cada tienda

| Estado | Qué significa |
|---|---|
| **Pendiente** | Hoy no tiene venta ni informe |
| **Venta hoy** | Hoy le registraste al menos una venta |
| **Local cerrado** | Informaste que estaba cerrada |
| **Sin venta** | La visitaste y no compró |
| **No encontrado** | No encontraste la tienda o a quien atiende |
| **Reagendar visita** | Quedó para otro día |

Cada tienda muestra además **Ubicación verificada** o **Ubicación aproximada**, según la precisión del punto guardado.

## Inventario

### De dónde salen las existencias

Las existencias son las del último inventario que cargaste, menos las ventas que has hecho y que el administrador todavía no ha incluido. Por eso bajan apenas vendes. En el celular no se ven los costos.

Ejemplo: el inventario dice que llevas 50 unidades de un dulce y vendes 4. El celular muestra 46. Cuando el administrador reciba tu jornada y te mande un inventario nuevo, esas 4 ya vendrán descontadas y no se restan otra vez.

### Recibir un inventario nuevo

El inventario que publica el administrador llega solo al sincronizar. Si no puedes sincronizar, puede mandarte el archivo: guárdalo, toca **Jornada** y, en **Recibir inventario**, toca **Elegir archivo de inventario**.

Debe quedar aplicado el inventario más reciente. No cargues uno viejo.

### Consultar el inventario

Toca **Inventario**. Arriba hay dos contadores: **Stock bajo** y **Agotadas**. Si hay productos con pocas unidades aparece además un aviso.

Para buscar, escribe en **Buscar producto…** el nombre o el código de barras. El botón **Filtros** abre las opciones y **Ocultar** las cierra.

Tabla: Filtros del inventario

| Filtro | Opciones |
|---|---|
| Categoría | **Todas las categorías** o **General** |
| Existencias | **Todo el stock**, **Stock normal**, **Stock bajo**, **Agotados** |
| Variantes | **Todas las variantes**, **Variantes activas**, **Variantes inactivas** |
| Orden | **Nombre (A–Z)** o **Nombre (Z–A)** |
| Pestañas | **Todos**, **Activos**, **Inactivos** |

Todos los productos que recibe el celular están activos, así que las opciones de inactivos aparecen vacías. Para volver a ver todo usa **Limpiar filtros**.

Cada producto muestra su categoría, el número de variantes, el total de unidades y si está activo. Junto al número aparece **OK**, **Bajo** (cinco unidades o menos) o **Agotado** (cero). Toca **Ver 1 variante** para ver el precio, las unidades, el mínimo y el código; **Ocultar variantes** lo cierra. Abajo puedes cambiar de página y escoger cuántos productos mostrar.

## Vender

### Registrar una venta

1. Toca **Vender**.
2. En **Vender en**, escoge la tienda.
3. Toca los productos. Cada toque suma una unidad y el número aparece junto al producto.
4. Toca **Ver carrito**.
5. Revisa las cantidades.
6. En **Pago**, escoge la forma y el valor.
7. Toca **Confirmar venta**.
8. Espera el mensaje **Venta #(número) registrada correctamente en (tienda).**
9. Toca **Nueva venta** para continuar.

### Buscar y agregar productos

Sin escribir nada aparece la lista completa. Cada producto muestra su nombre, **(número) disponibles** o **Agotado**, y el precio. Los agotados también se pueden vender, con confirmación.

Para buscar, escribe en **Buscar producto…**. Con menos de tres caracteres dice **Escribe 3 caracteres para ver opciones.** Después aparecen las coincidencias con precio y existencias. Si no hay, dice **No se encontraron productos con ese texto.**

### Vender más de lo que dice el sistema

A veces el producto está en tu carga aunque la aplicación diga que no. Puedes venderlo:

1. Agrega el producto al carrito, aunque diga **Agotado**.
2. Aparece el aviso **Vas a vender más de lo que dice el sistema**.
3. Completa el pago y toca **Confirmar venta**.
4. Lee la pregunta, por ejemplo **Gomitas: el sistema dice 0, ¿vender 5?**
5. Acepta solo si de verdad vas a entregar esas unidades. Si cancelas, no se registra nada.

Las existencias quedan en negativo y el computador las registra así. El administrador las corregirá. Esto necesita que el computador del administrador tenga una versión que acepte ventas en negativo: pregunta antes de usarlo.

### El carrito

Tabla: Controles del carrito

| Control | Qué hace |
|---|---|
| **Ver carrito** | Abre el carrito y muestra el total |
| **Seguir vendiendo** | Vuelve a la lista sin perder lo agregado |
| Botones de restar y sumar | Cambian la cantidad de un producto |
| Botón con una equis | Quita ese producto |
| **Vaciar carrito** | Borra todo. Pide un segundo toque en **¿Seguro?** |

El carrito muestra el precio de cada unidad, la cantidad, el subtotal y las existencias.

### El pago

Tabla: Campos y botones del pago

| Elemento | Qué significa |
|---|---|
| **Total a pagar** | Valor de la venta |
| **Efectivo**, **Tarjeta**, **Transferencia** | Forma de pago |
| Valor del pago | Cuánto se paga con esa forma |
| **Llenar con el total** | Escribe el valor que falta en la primera forma de pago |
| **+ Agregar forma de pago** | Permite repartir el pago |
| **Recibido en efectivo** | Billetes que entrega la tienda, para calcular el vuelto |
| **Exacto** y botones de billetes | Llenan el efectivo recibido con un toque |
| **Vuelto** | Lo que debes devolver |

Tabla: Estados del pago

| Estado | Qué hacer |
|---|---|
| **Falta (valor)** | Completa los pagos |
| **Sobran (valor)** | Baja alguno de los pagos |
| **Pagos completos** | Ya puedes confirmar |

El botón **Confirmar venta** solo funciona cuando los pagos suman el total y el efectivo recibido alcanza. Mientras guarda dice **Registrando...**: no salgas de la pantalla.

### Ejemplos de pago

Ejemplo de pago en efectivo: el total es $ 18.500. Toca **Llenar con el total**. En **Recibido en efectivo** escribe 20000. Aparece **Vuelto: $ 1.500**. Confirma.

Ejemplo de pago repartido: el total es $ 30.000 y la tienda paga $ 10.000 en efectivo y el resto por transferencia. En la primera línea deja **Efectivo** y escribe 10000. Toca **+ Agregar forma de pago**, escoge **Transferencia** y escribe 20000. Debe decir **Pagos completos**.

### Mensajes al vender

Tabla: Mensajes de la pantalla de venta

| Mensaje | Qué hacer |
|---|---|
| **No hay tiendas asignadas** | Crea una tienda desde **Visitas** |
| **Selecciona una tienda asignada antes de registrar la venta.** | Escoge la tienda |
| **Agrega al menos un producto al carrito** | Toca un producto |
| **Vas a vender más de lo que dice el sistema** | Revisa las cantidades; al confirmar se te preguntará |
| **Stock insuficiente para (producto).** | Vuelve a confirmar la venta y responde la pregunta |
| **Faltan (valor) por cubrir en los pagos** | Completa los pagos |
| **Los pagos exceden el total en (valor)** | Ajusta los pagos |
| **El efectivo recibido es menor al efectivo por cubrir** | Escribe el efectivo que de verdad recibiste |
| **Ingresa un valor válido para el efectivo recibido** | Corrige el número |
| **Los precios cambiaron** y el detalle | Revisa el total y los pagos, y confirma otra vez |

Si la aplicación se traba después de confirmar, **no repitas la venta sin mirar primero el Historial**.

## Historial de ventas

### Consultar

Toca **Historial**. Abre mostrando las ventas de hoy. Arriba aparecen **Mis ventas** (cuántas) y **Vendido (completadas)** (cuánto dinero).

Tabla: Botones para escoger el período

| Botón | Qué muestra |
|---|---|
| **Hoy** | Ventas de hoy |
| **Ayer** | Ventas de ayer |
| **7 días** | La última semana |
| **Todo** | Todas las ventas guardadas |
| **Filtros** | Más opciones; el número indica cuántos filtros hay puestos |

Tabla: Filtros del historial

| Filtro | Qué escribir o escoger |
|---|---|
| **Estado** | **Todos**, **Completada**, **Cancelada** o **Reembolsada** |
| **Desde** y **Hasta** | Fechas del período |
| **N° venta** | El número de la venta, por ejemplo `12` |
| **Método de pago** | **Todos**, **Efectivo**, **Tarjeta** o **Transferencia** |

Toca **Filtrar** para aplicar y **Limpiar** para quitarlos.

Las ventas se agrupan por día, con la cantidad y el valor de cada día. Cada una muestra número, fecha, tienda, estado y total. Si hay varias páginas usa **Anterior** y **Siguiente**.

Si no hay resultados aparece **No hay ventas para este filtro**, con el botón **Quitar filtros** cuando hay filtros puestos.

### Detalle de una venta

Toca una venta. Verás la fecha, el estado, la tienda, los productos, los totales y los pagos. Ciérrala con la equis.

### Factura en PDF

1. Abre una venta **Completada**.
2. Toca **Descargar factura PDF**.
3. Escoge dónde guardar y toca **Guardar**.
4. Aparece **Factura PDF guardada.**

La aplicación guarda el archivo; envíalo tú. La factura sale con el nombre y el teléfono del negocio que venían en el archivo de configuración, y la dirección en blanco: revísalos antes de entregarla y avisa si están mal. Si aparece **No se pudo guardar la factura PDF**, revisa el espacio del celular.

## Visitas

Las ventas quedan registradas solas. Usa **Visitas** para contar lo que pasó cuando **no hubo venta**.

### Registrar una visita

1. Toca **Visitas**.
2. Escoge la **Tienda asignada**. Debajo aparece su dirección.
3. Escoge la **Fecha de visita**; no puede ser posterior a hoy.
4. Escoge el **Resultado**.
5. Si escogiste **Sin venta**, escoge el **Motivo**.
6. Si hace falta, escribe **Observaciones** (máximo 500 caracteres).
7. Toca **Guardar informe**.

Tabla: Resultados de una visita

| Resultado | Cuándo usarlo |
|---|---|
| **Local cerrado** | La tienda estaba cerrada |
| **Sin venta** | Te atendieron y no compraron |
| **No encontrado** | No encontraste la tienda o a la persona |
| **Reagendar visita** | Hay que volver otro día |

Tabla: Motivos de una visita sin venta

| Motivo | Cuándo usarlo |
|---|---|
| **Local cerrado** | No estaban atendiendo |
| **Tiene inventario** | Todavía tiene producto |
| **Precio** | No compró por el precio |
| **Dueño ausente** | No estaba quien decide |
| **Otro motivo** | Explícalo en observaciones |

Al guardar aparece **Informe guardado para (tienda).** Abajo, **Mis informes recientes** muestra los últimos diez. Si guardas otro informe de la misma tienda y la misma fecha, reemplaza al anterior.

Tabla: Errores al guardar un informe

| Mensaje | Qué hacer |
|---|---|
| **Selecciona una tienda que tengas asignada.** | Escoge una tienda de la lista |
| **Selecciona el resultado de la visita.** | Escoge el resultado |
| **Selecciona el motivo de la visita sin venta.** | Escoge el motivo |
| **No se pudieron guardar los informes** | Revisa el espacio y vuelve a intentar |

## Cerrar la jornada

### Qué se entrega

El archivo de la jornada lleva tus ventas y visitas pendientes de enviar, y las tiendas que creaste y aparecen en ellas. Va **firmado**: si alguien cambia algo dentro, el computador lo rechaza.

### Cerrar y guardar

1. Toca **Jornada**.
2. Revisa el resumen, por ejemplo **3 venta(s) · $ 29.600 · 1 informe(s)**.
3. Toca **Cerrar jornada y guardar**. La jornada se sube sola a Drive; si no hay internet queda pendiente.
4. En la pantalla de archivos, escoge la carpeta y toca **Guardar** (según el idioma puede decir **Save**).
5. Lee **Se guardó Jornada_(fecha)_(hora)_(tu nombre).json. Envíalo a tu administrador.**
6. Con la sincronización conectada no tienes que enviar el archivo: consérvalo como copia. Envíalo solo si el administrador lo pide.

Si no tienes nada pendiente dice **No tienes nada pendiente por enviar** y el botón no se puede tocar. Si hay varios días atrasados, salen todos en un solo archivo.

### Compartir la jornada

*Sin probar:* el envío desde un celular real.

En vez de guardar el archivo y adjuntarlo a mano, puedes mandarlo desde la aplicación.

1. Opcional: en **Jornada**, escribe el **Correo del administrador**. Queda guardado en tu celular.
2. Cierra la jornada como siempre.
3. Toca **Compartir la última jornada**.
4. En el menú de Android escoge la aplicación: correo, Drive, WhatsApp u otra.
5. Antes de enviar, revisa que el archivo salga adjunto.

El correo aparece ya escrito solo en las aplicaciones de correo. La aplicación no envía nada por sí sola ni te pide contraseñas. Compartir no marca la jornada como recibida: eso ocurre cuando cargas un inventario nuevo del administrador.

Si aparece **No se pudo compartir el archivo**, usa **Volver a guardar la última** y adjunta el archivo tú mismo.

### Historial de jornadas

En **Jornada**, la tarjeta **Historial de jornadas** guarda la lista de lo que has cerrado. Toca **Ver jornadas**.

Tabla: Datos y botones del historial de jornadas

| Elemento | Qué significa |
|---|---|
| Fecha | Día de la jornada |
| **venta(s)** y valor | Ventas completadas de esa jornada |
| **Confirmada por el PC** | El último inventario que cargaste ya la incluye |
| **Sin confirmar** | Todavía no aparece en el inventario del administrador |
| **Compartir** | Abre el menú de Android para enviar otra vez esa jornada |
| **Anterior** y **Siguiente** | Cambian de página |
| **Ver todas** | Muestra también las de hace más de 90 días |

La lista empieza con los últimos 90 días. No se borra ninguna jornada.

### Aviso de jornadas sin confirmar

Si una jornada lleva 3 días o más sin confirmar, aparece un aviso en **Inicio** y en **Jornada**. Envíala otra vez. Si ya la habías enviado, pide al administrador un inventario nuevo y cárgalo. Si sigue igual, puede que alguna de sus ventas no haya entrado en el computador.

### Si el archivo no se guardó

Al cerrar, las ventas quedan marcadas como entregadas aunque canceles la pantalla de guardar. En ese caso aparece **No guardaste el archivo.**

1. Toca **Volver a guardar la última**.
2. Guarda el archivo y envíalo.

**Envía el archivo apenas lo guardes.** Ese botón solo recupera el cierre más reciente.

### Si quedó atrás una jornada anterior

Cuando hay jornadas anteriores a la última que el administrador todavía no ha confirmado, aparece **Guardar todas las sin confirmar**, con el número de jornadas. Guarda un solo archivo con todas; envíalo. El computador reconoce las que ya había recibido y no duplica ventas.

Una jornada queda confirmada cuando cargas un inventario que el administrador generó después de recibirla. Por eso el botón puede seguir apareciendo aunque ya hayas enviado los archivos.

Después de guardar, comprueba en tus archivos que no pese **0 bytes**. Si está vacío, vuelve a guardarlo.

### Errores al cerrar

Tabla: Errores al cerrar la jornada

| Mensaje | Qué hacer |
|---|---|
| **No hay ventas ni visitas nuevas para enviar.** | Ya está cerrada. Usa **Volver a guardar la última** |
| **La clave de firma de este celular está dañada** | No desinstales. Avisa al administrador |
| **No se pudo crear la clave de firma** o **guardar la clave de firma** | Libera espacio y vuelve a intentar |

Si falla la firma no se guarda ningún archivo; tus ventas siguen en el celular y puedes usar **Volver a guardar la última**.

## Vincular el celular con el computador

*Sin probar:* la vinculación en el computador.

El computador solo acepta jornadas firmadas de celulares que el administrador haya autorizado. Se hace una vez por celular.

La **huella** identifica tu celular. La ves en **Jornada**, en la tarjeta **Huella de este celular**, con un botón **Copiar huella**.

1. Envía tu primera jornada.
2. Dale tu huella al administrador.
3. El administrador abre tu jornada en el computador, compara la huella y toca **Vincular este celular**.

Si la jornada quedó rechazada, en **Jornada** aparece **El PC rechazó la jornada** con el motivo. Cuando el administrador te vincule, toca **Reenviar**.

Si reinstalas la aplicación o cambias de celular, **la huella cambia**: el administrador debe quitar el vínculo anterior antes de vincular el nuevo.

## Nombres de los archivos

Todo lo que guardas se llama **Tipo_AAAA-MM-DD_HH-mm_Nombre**, sin tildes, para reconocerlo en Drive o en el correo. Por ejemplo, **Jornada_2026-12-15_18-30_Juan-Perez.json**.

Tabla: Nombres de archivo

| Tipo | Fecha que lleva | Nombre |
|---|---|---|
| **Jornada** | La de la jornada | El tuyo |
| **Informes** | La de hoy | El tuyo |
| **Respaldo** | La de hoy | El tuyo |
| **Factura-(número)** | La de la venta | El cliente, la tienda o el tuyo |

La hora de la jornada, los informes y el respaldo es la del momento en que guardas. Si guardas dos en el mismo minuto, el segundo termina en **-2**.

## Respaldo

El respaldo es una copia de los datos de la aplicación: productos, ventas, inventarios, jornadas, tiendas y visitas. Sirve si el celular se daña, se pierde o hay que reinstalar.

No incluye tu nombre, tu ID ni la clave con que se firma.

### Guardar un respaldo

1. Toca **Jornada**.
2. En **Respaldo del celular**, toca **Guardar respaldo**.
3. Escoge la carpeta y toca **Guardar**.
4. Aparece **Respaldo guardado. Súbelo a Drive o envíatelo por correo.**
5. Saca una copia fuera del celular.

El archivo se llama **Respaldo_(fecha)_(hora)_(tu nombre).json.gz** y va comprimido. No lo abras ni le cambies el nombre.

Crece unos pocos MB por cada año de ventas: si tu correo no lo admite como adjunto, súbelo a Drive. Con varios años puede tardar medio minuto o más; espera el mensaje antes de salir de la aplicación.

La tarjeta muestra cuántas ventas están sin enviar, o **Todo enviado**, y la fecha del **Último respaldo**. Si hay ventas sin enviar y pasan más de cuatro horas, aparece **Guarda uno ahora.**

Haz al menos un respaldo cada día que vendas. Si no se puede guardar, aparece **No se pudo guardar el respaldo** y la causa.

### Restaurar en un celular nuevo

Solo funciona en un celular nuevo o con la aplicación recién instalada, sin ventas, visitas, tiendas ni jornadas.

1. Abre la aplicación y regístrate con el mismo nombre completo de antes.
2. No vendas ni crees tiendas todavía.
3. Toca **Jornada**.
4. Toca **Restaurar en un celular nuevo** y escoge el respaldo. Sirven los **.json.gz** y los **.json** guardados con versiones anteriores.
5. Acepta la pregunta **¿Restaurar este respaldo?**
6. Espera **Listo: se recuperaron (número) venta(s) del respaldo del (fecha).** La aplicación se recarga.
7. Vincula otra vez el celular con la huella nueva.

Lo que hiciste después del último respaldo no se recupera.

Tabla: Errores al restaurar un respaldo

| Mensaje | Qué hacer |
|---|---|
| **El archivo no es un respaldo del celular de CashFlow** | Escoge el archivo de respaldo, no el de jornada ni el de inventario |
| **El respaldo está incompleto** o **está dañado** | El archivo se cortó o se alteró al copiarlo. No se cambió nada en el celular. Cópialo otra vez o usa otro respaldo |
| **El archivo llegó vacío (0 bytes).** | Elige otro respaldo y avisa al administrador |
| **El respaldo es de una versión más nueva de la app** | Actualiza la aplicación |
| **Este celular ya tiene** ventas, visitas, tiendas o jornadas | No se restaura encima. Consulta antes de borrar nada |
| **La última restauración no terminó** | Vuelve a escoger el mismo archivo |
| **Una restauración del respaldo quedó a medias** | Termina la restauración antes de vender |
| **Este respaldo es del vendedor con ID…** | Regístrate con el nombre de ese vendedor. No borres datos sin preguntar |

### Copia de mis informes

Es opcional y no reemplaza la jornada ni el respaldo. **Exportar mis informes** guarda solo tus informes de visita. **Importar mis informes** los trae de vuelta, siempre que sean tuyos y de tiendas de tu ruta.

## Capacitación

*Sin probar:* las lecciones en el celular.

Se abre desde **Inicio**, en **Capacitación**. Tiene seis módulos: el celular del vendedor, vender en la ruta, el inventario, tiendas y visitas, cerrar la jornada y el historial.

En cada módulo lee las lecciones y toca **Marcar como entendido**, usa **Ir a la pantalla** para practicar y responde la evaluación con **Comprobar respuestas**. Hay un glosario de términos. Si tu celular no permite la lectura en voz alta, no aparecen los botones de voz.

Al practicar en la pantalla real se registran datos de verdad: **no confirmes ventas de práctica**, porque no las puedes anular.

## Ejemplo de un día de trabajo

1. Por la mañana abres **Jornada** con internet y tocas **Sincronizar ahora**.
2. Revisas en **Mis tiendas** cuáles están **Pendientes**.
3. En la primera tienda vendes 4 bolsas de gomitas: escoges la tienda, agregas el producto, cobras y confirmas.
4. La segunda tienda está cerrada: registras en **Visitas** el resultado **Local cerrado**.
5. A medio día guardas un respaldo.
6. Al terminar, cierras la jornada con internet y revisas que **Pendientes por subir** quede en 0.
7. Guardas un último respaldo.

## Problemas frecuentes

Tabla: Problemas de sincronización

| Problema | Qué hacer |
|---|---|
| No aparecen tus tiendas | Sincroniza; revisa el aviso en **Jornada** y tu nombre |
| El inventario no cambia | Toca **Sincronizar ahora**; pide al administrador que lo publique |
| Quedan jornadas pendientes por subir | Conéctate a internet y sincroniza |

### Otros problemas

Tabla: Problemas y soluciones

| Problema | Qué hacer |
|---|---|
| Un producto sale **Agotado** y sí lo tienes | Véndelo y confirma la pregunta; avisa al administrador |
| Un producto no aparece | Carga el último inventario; si sigue igual, avisa |
| Vendiste a la tienda equivocada | Anota el número de la venta y avisa; no la puedes anular |
| Registraste una venta dos veces | Avisa al administrador con los dos números |
| Aparece **No tienes nada pendiente** justo al abrir | Espera unos segundos a que cargue |
| El administrador no recibió el archivo | Usa **Volver a guardar la última** y envíalo otra vez |
| El computador dice que el celular no está vinculado | Sigue la sección de vinculación |
| La firma no corresponde | Avisa: puede que reinstalaste o que el archivo se modificó |
| **Los datos de este celular son de una versión más nueva** | Actualiza la aplicación |
| La aplicación va lenta o no responde | Ciérrala y ábrela; antes de repetir una venta mira el **Historial** |
| Se perdió o dañó el celular | Avisa de inmediato y restaura el respaldo en otro celular |

## Qué falta por probar

*Sin probar en un celular real:* el registro con Drive, la subida y bajada de archivos, el reenvío tras un rechazo, el mapa y la ruta, las lecciones de capacitación y la vinculación en el computador.

## Glosario

Tabla: Términos usados en el manual

| Término | Significado |
|---|---|
| **Jornada** | El trabajo de un día que se entrega al administrador |
| **Informe de visita** | Nota de lo que pasó en una tienda sin venta |
| **Inventario** | Lista de productos, precios y existencias |
| **Existencias** o **stock** | Unidades disponibles para vender |
| **Variante** | Presentación de un producto |
| **Huella** | Código corto que identifica tu celular |
| **Firma** | Sello digital que demuestra que el archivo no se cambió |
| **Respaldo** | Copia de los datos para recuperarlos |
| **Sincronizar** | Enviar lo pendiente y recibir lo nuevo por Drive |
| **Código de conexión** | Clave que une el celular con la carpeta de Drive del negocio |
| **Restaurar** | Volver a cargar un respaldo |
| **Vuelto** | Dinero que devuelves cuando pagan con más efectivo |
| **ID de vendedor** | Código con el que el administrador te identifica |
