# Manual de usuario de CashFlow POS para el computador

## Antes de empezar

Este manual es para quien administra el negocio. El computador **no vende ni lleva caja**: las ventas las hacen los vendedores con el celular, y aquí se reciben, se revisan y se administran el inventario, los clientes, las deudas, los proveedores y los informes. El celular tiene su propio manual.

El manual describe la versión 0.1.7. Se redactó revisando el código de la aplicación. **Las pantallas todavía no se han probado con la app abierta**: si algo no coincide, anótalo y avisa a soporte.

### Cómo leer este manual

- Los nombres en **negrita** son botones, pestañas o campos tal como aparecen en la pantalla.
- Los textos en *cursiva* son mensajes o títulos que muestra la aplicación.
- Los campos marcados con un asterisco en la aplicación son obligatorios.

### Palabras que se usan

Tabla: Términos usados en el manual
| Término | Significado |
|---|---|
| Jornada | Archivo que envía un vendedor con sus visitas, ventas y tiendas nuevas de un día |
| Variante | Cada presentación de un producto (color, talla, sabor, tamaño), con su propio precio y existencias |
| Kardex | Historial de entradas, salidas y ajustes de un producto |
| Huella | Código corto, como `3F9A-0C21-B7D4-88E1`, que identifica la clave de un celular |
| Vincular | Autorizar un celular para que el computador acepte sus jornadas firmadas |
| Respaldo | Copia de seguridad de todos los datos (*backup*) |

## La primera vez

### Conectar la base de datos

Si la aplicación no sabe dónde está la base de datos, muestra *Conexión a la base de datos*. La base es PostgreSQL y debe estar instalada en el equipo.

1. Completa **Servidor**, **Puerto** (un número entre 1 y 65535), **Usuario de PostgreSQL**, **Contraseña de PostgreSQL** y **Nombre de la base**, con los datos elegidos al instalar PostgreSQL.
2. Pulsa **Probar conexión**. Si sale bien verás *Conexión correcta*, junto con un aviso: la base ya existe y se usará con sus datos, o no existe y se creará vacía.
3. Pulsa **Guardar y reiniciar**. El botón solo se activa después de una prueba correcta.

### Activar la licencia

1. En *Activa CashFlow POS* pulsa **Copiar** junto al **Identificador de instalación**.
2. Envía ese identificador a quien emite tu licencia.
3. Cuando recibas el archivo, pulsa **Importar archivo de licencia** y selecciónalo (es un archivo `.json`).

Si cambiaste de equipo, pulsa primero **Restaurar datos desde un backup** y después importa la licencia: la licencia no viaja dentro del respaldo.

La licencia puede ser de compra perpetua o de alquiler. Cuando hay un aviso de renovación, puedes pulsar **Importar renovación** o **Más tarde**. Si el alquiler vence, la aplicación muestra *El alquiler venció* y queda bloqueada hasta importar una licencia renovada.

### Crear el administrador

1. En *Crea el administrador* escribe el **Usuario**: de 3 a 50 caracteres, con letras sin tilde, números, punto, guion o guion bajo.
2. Escribe el **Nombre** de la persona responsable.
3. Escribe la **Contraseña** y repítela. Debe tener entre 8 y 128 caracteres y no puede ser solo espacios.
4. Pulsa **Crear administrador y entrar**.

Guarda la contraseña en un lugar seguro. Todas las acciones quedan registradas a nombre de quien inicie sesión.

### Qué hacer después

1. Configura las copias de seguridad antes de cargar datos (sección *Copias de seguridad*).
2. Completa los datos del negocio en **Ajustes → Negocio**.
3. Carga el inventario, uno a uno o desde Excel.
4. Crea los trabajadores y envíales el inventario.

## Entrar, salir y moverse

### Iniciar y cerrar sesión

En *Inicia sesión* escribe usuario y contraseña y pulsa **Entrar**. Para salir, pulsa **Cerrar sesión** en la parte de abajo del menú. La sesión también se cierra sola tras **30 minutos** sin usar el teclado ni el ratón.

Si olvidaste la contraseña, pide a otro usuario que la restablezca en **Ajustes → Usuarios**. Si nadie puede entrar, contacta a soporte: se puede restablecer desde el equipo y queda registrado en la **Auditoría**.

Si una pantalla falla al abrirse, la aplicación no se queda en blanco: muestra *Algo salió mal en esta pantalla*, con los botones **Reintentar** y **Recargar la aplicación**. Tus datos no se pierden. Al cambiar de sección el aviso desaparece solo.

### El menú lateral

Tabla: Secciones del menú lateral
| Sección | Para qué sirve |
|---|---|
| Inventario | Productos, categorías y existencias |
| Historial ventas | Ventas recibidas: consultar, anular y reimprimir |
| Clientes | Directorio de clientes y tiendas, y mapa por zonas |
| Entregas | Días y rutas de entrega, agenda y lo que se entrega cada día |
| Por hacer | Todo lo que espera una decisión tuya, en un solo lugar |
| Cuentas | Lo que te deben los clientes (Fiados) y lo que debe el negocio (Deudas), en dos pestañas |
| Proveedores | Directorio, reposición y listas de compras |
| Trabajadores | Jornadas del celular, equipo, tiendas y ventas por día |
| Reportes | Informes del negocio |
| Auditoría | Registro de todo lo que pasa en el sistema |
| Ajustes | Negocio, apariencia, usuarios, respaldos y actualizaciones |
| Capacitación | Lecciones, prácticas y glosario |

El menú muestra además la fecha, la hora y el estado del último respaldo. Puedes ocultar secciones y asignarles teclas en **Ajustes → Menú lateral** y **Ajustes → Atajos**.

## Recibir las jornadas

Es la tarea de todos los días. Está en **Trabajadores → Recepción de jornadas**.

### Indicadores de la parte superior

Tabla: Indicadores de recepción
| Indicador | Qué muestra |
|---|---|
| Al día (últimos 10 días) | Porcentaje de jornadas recibidas sobre las esperadas en los últimos 10 días (sin contar hoy, domingos ni días marcados como no trabajados) |
| Pendientes | Días sin archivo |
| Llegaron tarde | Jornadas recibidas después del día siguiente a la venta |

### Estado de sincronización

Arriba de **Recepción de jornadas** hay una tarjeta que responde: *¿está viajando todo?* Muestra un semáforo y una frase («Todo al día» o «N cosas por revisar»):

Tabla: Colores del semáforo
| Color | Significa |
|---|---|
| Verde | Bien |
| Ámbar | Hay algo por revisar |
| Rojo | Requiere tu atención |
| Gris | No se usa o todavía no hay datos |

La tarjeta tiene filas para **Canales** (Google Drive y relé), **Inventario** (cuándo se publicó por última vez y cuántos productos quedan sin código de barras) y **Por vendedor** (última jornada recibida, ventas por reintentar, ediciones por decidir). Una fila con algo pendiente trae un botón que te lleva a la pantalla donde se resuelve. **Revisar ahora** vuelve a consultar. Más abajo, **Qué funciones admite este PC** indica cuáles de las funciones nuevas del celular (fiados, ediciones, devoluciones atribuidas, arrepentimientos) acepta esta versión.

Algunos datos todavía no llegan a esta tarjeta (por ejemplo el almacenamiento del relé o el número de versión del inventario publicado); la propia tarjeta lo avisa y esas filas dicen «no disponible».

### Cargar los archivos

1. Arrastra los archivos `.json` al recuadro, o haz clic en él para elegirlos. Puedes cargar varios a la vez, de cualquier trabajador y fecha.
2. Revisa la lista **Revisa antes de agregar**: vendedor, día, visitas, total, avisos y la línea *Inventario*, que indica cuántas unidades se descontarán.
3. Si todo está bien, pulsa **Agregar N jornada(s)**. Para no agregar nada, pulsa **Cancelar**.

Tabla: Estados de cada archivo en la revisión
| Estado | Significado | Qué hacer |
|---|---|---|
| Lista | Se puede agregar | Revisar los datos y agregar |
| Ya estaba | Esa jornada ya se recibió | Nada: no se duplica |
| Con errores | El archivo tiene datos que no se pueden leer | Leer el mensaje y pedir el archivo de nuevo |

El botón **Agregar** no se activa mientras alguna firma no se acepte. Si el mensaje dice que el celular no está vinculado, que la firma no corresponde a la clave vinculada o que fue revocado, sigue los pasos de la sección *Firma y vinculación de celulares*.

Al terminar, la aplicación informa cuántas ventas se guardaron. Las ventas que tuvieron problemas se listan con su motivo y quedan en la pestaña **Ventas por resolver**.

### Sincronizar con Google Drive

Los celulares envían sus ventas y visitas solos (no hay «cerrar jornada» en el celular) y las dejan en una carpeta de Google Drive; el computador las trae desde ahí por conexión directa, sin que pases archivos a mano. Es la tarjeta **Google Drive** de **Trabajadores → Recepción de jornadas**. No necesitas instalar Google Drive para escritorio.

1. Escribe la dirección y la clave del script de Drive y pulsa **Probar conexión** y luego **Guardar**. La clave queda guardada solo en Windows; la tarjeta muestra «Clave guardada».
2. La tarjeta muestra la hora del último chequeo y los conteos: *Nuevas*, *Con error*, *Procesadas* y *En cuarentena (rechazadas)*.
3. Con la aplicación abierta, el computador revisa Drive cada 30 segundos y **guarda solo** las ventas de los celulares de tu equipo: aparece el aviso *Llegaron N venta(s) del celular y ya están guardadas*. Si el computador no reconoce un celular (otra clave, revocado), no guarda esa jornada y te pregunta con **Aceptar este celular**. Lo que quede detectado sin guardar aparece en **Traer de Drive (N nuevas)**: al pulsarlo se abre la revisión **Revisa antes de agregar** y ahí pulsas **Agregar**. Con la aplicación cerrada, las jornadas esperan en Drive hasta que la abras.
4. **Revisar ahora** busca archivos nuevos sin esperar, **Limpiar ahora** borra el historial vencido y **Quitar conexión** desactiva Drive. **Sincronizar ahora** publica a los celulares y revisa las jornadas nuevas.

**Al activar Drive se exige firma.** Cualquiera con acceso a la carpeta podría dejar un archivo falso, así que desde ese momento solo se aceptan jornadas firmadas por un celular vinculado (ver la sección siguiente). Los equipos que ya usaban Drive quedaron con la firma exigida al actualizar a esta versión. Si por alguna razón necesitas aceptar jornadas sin firma, la tarjeta ofrece el botón **Exigir firma** cuando está apagada.

**Qué pasa con cada archivo.** Una jornada aprobada se mueve a *procesadas*. Una rechazada se mueve a *rechazadas* junto con un archivo de texto que explica el motivo; el celular lo lee y le indica al vendedor qué hacer. Si el vendedor la reenvía corregida, vuelve a aparecer como nueva. Cada día se borra lo archivado hace más de 30 días y las jornadas procesadas o rechazadas hace más de 90. Las procesadas se borran por tandas (hasta 150 por día), así que después de mucho tiempo sin abrir la aplicación la limpieza tarda varios días en ponerse al día.

Los archivos que terminan en `.tmp` son temporales y se ignoran.

**Publicación hacia los celulares.** El computador también deja en Drive, para cada vendedor, su archivo de configuración y su inventario con sus tiendas. Se publica solo:

- al activar Drive, para **todos** los trabajadores activos, incluidos los creados antes;
- al crear o editar un trabajador y al asignar tiendas;
- después de confirmar un cambio de inventario;
- cada día a la hora que elijas en **Publicar cada día a las**, y cuando pulses **Sincronizar ahora**.

Si en ese momento no se puede publicar (por ejemplo, Drive no está abierto o la carpeta no está disponible), el cambio queda **pendiente**: la aplicación lo reintenta cada 15 minutos y al abrirse. La tarjeta muestra la última publicación y cualquier error. Solo se reescriben los archivos que cambiaron.

Al dar de baja o cambiar el nombre de un trabajador, su archivo de configuración anterior no se borra de Drive: se archiva junto con los viejos, y el celular sigue viendo el vigente. Un ID nuevo cuenta como otro vendedor y tiene su propia carpeta.

### Firma y vinculación de celulares

Los celulares firman sus jornadas para que el computador detecte archivos modificados. El celular de un vendedor activo de tu equipo se vincula **solo** la primera vez. Solo se te pregunta cuando llega un celular con otra clave que la ya vinculada (por ejemplo, el vendedor reinstaló la aplicación) o uno revocado: aparece **Aceptar este celular (huella …)** o, al cargar un archivo a mano, **Vincular este celular**.

1. Confirma con el vendedor que cambió o reinstaló su celular (el celular ya no muestra su huella; la huella es la que ves en el computador).
2. Solo si lo reconoces, pulsa **Aceptar este celular** (o **Vincular este celular**).

Tabla: Mensajes de firma
| Mensaje | Significado | Qué hacer |
|---|---|---|
| *Firmada por el celular vinculado* | Todo correcto | Agregar la jornada |
| *El celular … no está vinculado* | Archivo cargado a mano de un celular que aún no se conocía | Confirmar con el vendedor y vincular |
| *Jornada sin firma* | Se acepta, pero no se puede comprobar que no fue modificada | Actualizar la app del celular cuando sea posible |
| *Este equipo exige jornadas firmadas* | El archivo no trae firma | Actualizar la app del celular y generar el archivo de nuevo |
| *La firma no corresponde a la clave vinculada* | El celular se reinstaló o cambió, o el archivo puede ser falso | Si sabes que se reinstaló o cambió, pulsar **Revocar** y vincular el nuevo tras confirmarlo con el vendedor. Si no, no importarlo y avisar a soporte |
| *La firma no coincide* | El archivo se modificó después de salir del celular | No usarlo y pedir el original |
| *El celular … fue revocado* | Se retiró su autorización | Si vuelve a estar autorizado, pulsar **Vincular este celular** tras confirmarlo con el vendedor. Si no, no importar el archivo |

**Importante:** cada vendedor puede tener un solo celular vinculado. Después de pulsar **Revocar**, vuelve a cargar el archivo del celular nuevo y aparecerá el botón **Vincular este celular**. Vincúlalo solo si confirmas con el vendedor que cambió de celular.

**Rutas:** el archivo de inventario lleva las tiendas asignadas a cada vendedor, y cada celular toma las suyas. Si cambias una ruta, genera el inventario otra vez y mándalo: al recibirlo, el celular agrega las tiendas nuevas y quita las que ya no son suyas.

**Antes de volver a vincular** un celular que se reinstaló, resuelve las ventas de ese vendedor que estén en **Ventas por resolver**. Después de vincular el nuevo, las anteriores ya no se pueden reintentar, solo descartar.

En el recuadro **Celulares vinculados**, al final de la pantalla, puedes ver cada celular, su huella, quién lo vinculó y cuándo. **Revocar** pide confirmación con **Sí, revocar**. La casilla **Exigir firma en todas las jornadas** rechaza los archivos sin firma: actívala solo cuando todos los celulares tengan la app que firma.

### Precios distintos a los de referencia

Si una venta tiene un precio distinto al que tenía el inventario enviado al celular, la venta **se guarda igual** y aparece en *Precios distintos a los de referencia*, con la factura, el producto, el precio cobrado y el esperado. Comprueba con el vendedor que ese precio estaba autorizado. Anota lo que necesites antes de salir: el aviso aparece al terminar de agregar.

### Ventas sin existencias

Las ventas de una jornada **ya ocurrieron**, así que entran aunque no haya existencias, incluso si la variante tiene **Permitir stock negativo** en *No*. Las existencias quedan en negativo, el kardex guarda el antes y el después, y al terminar aparece el recuadro *Productos en negativo*. Registra la entrada que falta o haz un **Ajuste**. Las demás salidas de inventario siguen sin poder bajar de cero.

### La misma venta enviada dos veces

Si en el celular se restaura un respaldo anterior y el celular vuelve a enviar el día, el computador reconoce las ventas que ya tenía (misma hora, total, número y productos) y no las guarda otra vez. Lo mismo ocurre con las que descartaste. Al agregar la jornada indica cuántas eran y sus facturas, y queda registrado en **Auditoría**.

### Ventas por resolver

La pestaña **Trabajadores → Ventas por resolver** reúne las ventas de jornadas recibidas que no se guardaron, con vendedor, fecha y hora, tienda, total, productos, motivo y qué hacer.

1. Corrige lo que indica el motivo.
2. Pulsa **Reintentar**. No hace falta volver a cargar el archivo; se prueban todas las pendientes de ese día. No se puede reintentar si el celular está revocado, si cambió su vínculo, o si la jornada llegó sin firma y ahora se exige.
3. Si la venta no se debe contar, pulsa **Descartar…**, escribe el motivo (obligatorio) y pulsa **Descartar venta**. No se borra nada, queda en **Auditoría** y la venta no descuenta inventario.

Tabla: Motivos frecuentes de ventas por resolver
| Motivo | Qué hacer |
|---|---|
| *Producto inexistente para el código* | Crear el producto con ese código de barras y reintentar |
| *El código … identifica más de una variante* | Dejar el código en una sola variante y reintentar |
| *Los pagos no suman el total de la venta* | El dato del archivo no es válido: se corrige en el celular o se descarta |

El inventario que envías al celular indica qué jornadas ya están completas. Una jornada solo se incluye cuando no le queda **ninguna venta por resolver**.

### Seguimiento por día y pendientes

El recuadro **Seguimiento por día** muestra los últimos 10 días de cada trabajador. Toca un día recibido para ver sus ventas.

Tabla: Marcas del seguimiento por día
| Marca | Significado |
|---|---|
| Recibida | La jornada llegó a tiempo |
| Llegó tarde | Llegó después del día siguiente |
| Falta | No hay archivo de ese día |
| No trabajó | Se marcó como día no laborado |
| Domingo | No se espera jornada |
| Hoy, en curso | El día todavía no termina |

En **Pendientes** puedes pedir el archivo o pulsar **No trabajó**. Para deshacerlo, toca ese día en el seguimiento.

**Registro de recepción** muestra qué jornada llegó, de qué día y cuándo; **Ver día** abre sus ventas.

### Enviar el inventario al celular

1. Revisa antes los pendientes: si faltan jornadas, el stock real puede ser menor que el que sale.
2. En **Enviar inventario** pulsa **Descargar inventario (JSON)**. Se genera un archivo llamado `Inventario_AAAA-MM-DD_HH-mm_Negocio.json`.
3. Envíalo a tus trabajadores para que lo carguen en el celular.

Los productos sin código de barras **no se incluyen**; la aplicación indica cuántos quedaron fuera.

## Por hacer

**Por hacer** (en el menú lateral) junta en una sola pantalla lo que espera una decisión tuya. Cada fila muestra cuántas cosas hay, qué significan y un botón **Resolver** que te lleva a la pantalla donde se arreglan. La lista se actualiza sola cada 30 segundos y tiene un botón **Actualizar**. Si no hay nada, dice **Todo al día**.

Las filas que mueven dinero o datos van primero. Pueden aparecer:

- Ediciones de ventas por decidir.
- Ventas por resolver.
- Resultados de entrega por resolver.
- Informes de devolución por validar, y los rechazados al importar.
- Fiados vencidos, y fiados o abonos rechazados al importar.
- Jornadas por importar, y jornadas rechazadas o con error.
- Productos faltantes.

Si una consulta falla, la pantalla lo dice («No se pudo consultar…») para que no tomes lo que ves por completo. Cuando una lista tiene tope (por ejemplo 2.000 fiados), el número aparece como «2.000 o más».

El menú lateral muestra **insignias** con el número de pendientes junto a **Por hacer** (el total) y junto a Trabajadores, Devoluciones, Cuentas e Inventario (lo que corresponde a cada una). Pasan de 99 se ven como «99+».

### Acciones en lote

En **Ediciones de ventas**, **Ventas por resolver** y los **Informes de vendedores** de Devoluciones hay una barra de lote:

1. Filtra por **Vendedor** si quieres.
2. Marca las tarjetas una a una o pulsa **Seleccionar las N de la lista**. **Quitar selección** las desmarca.
3. Pulsa el botón de la barra: **Aprobar seleccionadas** o **Rechazar seleccionadas** (en Ventas por resolver son **Reintentar seleccionadas** y **Descartar seleccionadas**).
4. Lee la confirmación. Rechazar o descartar en lote pide **un motivo común** obligatorio.
5. El sistema procesa una por una, con las mismas reglas que si lo hicieras en cada tarjeta. Si alguna falla, las demás siguen y al final te dice cuáles fallaron y por qué.

En los informes de devolución, **Aprobar** en lote acepta lo que el vendedor declaró con el mismo mecanismo de siempre; los que necesitan revisión individual los rechaza el servidor y salen en la lista de fallidas. Revísalos uno por uno.

### Atajos de teclado en las bandejas

En **Ediciones de ventas** y **Ventas por resolver** puedes trabajar sin ratón:

Tabla: Atajos de las bandejas
| Tecla | Qué hace |
|---|---|
| J | Pasa a la tarjeta siguiente |
| K | Vuelve a la tarjeta anterior |
| A | Aplica la edición o reintenta la venta de la tarjeta elegida |
| R | Rechaza la edición o descarta la venta de la tarjeta elegida |

**A** y **R** solo actúan sobre una tarjeta que elegiste con J o K: una tecla suelta nunca decide dinero. No funcionan mientras escribes en un campo ni con una ventana abierta, y no se combinan con Ctrl, Alt ni Mayúsculas.

## Equipo, tiendas y ventas por día

### Equipo

En **Trabajadores → Equipo**:

1. Pulsa **＋ Crear trabajador**.
2. Escribe **ID del trabajador**, **Nombre completo** y **Cargo**.
3. Pulsa **Crear perfil**.

El ID debe ser **exactamente** el que usa el celular y no se puede cambiar después. Un vendedor nuevo también se registra solo al recibir su primera jornada.

**Nombres e IDs repetidos.** Dos trabajadores no pueden llamarse igual ni tener un ID equivalente (la aplicación ignora mayúsculas, tildes y espacios: *Ana López* y *ana lopez* son el mismo nombre). Si repites uno al crear, la aplicación lo numera sola y te avisa: *Ana López* queda como *Ana López 2* y el ID `ana` como `ana-2`. Puedes cambiarlo después con **Editar**. Al editar, si el nombre nuevo ya lo usa otro trabajador, la aplicación lo rechaza y pide cambiarlo.

### Configurar el celular de un vendedor

La forma normal es el **código de vinculación** (empieza con `CFP1.`): se genera en **Ajustes → Sincronización** con **Crear código de vinculación**, se le envía y el vendedor lo pega en su celular; queda con su nombre y sus tiendas sin escribir nada más. Trátalo como una contraseña. Si el celular no puede usar el código, queda el archivo de configuración:

1. Revisa en **Ajustes → Negocio** el nombre del negocio, el teléfono y el correo.
2. En la tarjeta del trabajador pulsa **Generar archivo de configuración**. Se guarda `Configuracion_AAAA-MM-DD_Nombre-del-vendedor.json`.
3. Envíaselo al vendedor para que lo cargue en su celular.

Con Google Drive activo no hace falta enviarlo: la aplicación lo publica sola al crear o editar el trabajador.

El archivo lleva el ID y el nombre del vendedor, el nombre del negocio, el correo del administrador y, si lo escribiste en Ajustes, el teléfono del negocio. No contiene claves ni contraseñas. Así el ID del celular coincide exactamente con el del computador.

Si llega una jornada con un ID que no existe pero solo se diferencia de uno registrado en mayúsculas, espacios o ceros, la revisión lo avisa. La jornada no se rechaza: si la agregas, se crea otro vendedor.

Cada tarjeta muestra lo vendido en 7 días, las visitas, las visitas con venta y los días recientes. Desde ella puedes **Ver recorrido**, **Ver sus tiendas** o **Editar**. Para dar de baja a alguien, edítalo, desmarca **Activo** y pulsa **Guardar**. Para reactivarlo, pulsa su nombre en *Dados de baja*.

### Tiendas y rutas

Las tiendas son los clientes registrados. En **Trabajadores → Tiendas y rutas**:

- Filtra por **Todas**, por vendedor o **Sin vendedor**.
- Busca por tienda o municipio.
- Marca **Solo por recuperar** para ver las que no compraron en su última visita o no tienen visitas.
- Abre una tienda para elegir su **Vendedor encargado**. El cambio se guarda al elegirlo.
- **Abrir en Google Maps** aparece si la tienda tiene ubicación; la ubicación llega con las jornadas.

### Ventas por día

En **Trabajadores → Ventas por día**:

1. Elige **Todo el equipo** o una persona.
2. Toca un día en la gráfica de los últimos 10 días. Un día marcado como incompleto tiene jornadas sin recibir.
3. Revisa lo vendido, las tiendas visitadas, los clientes nuevos, los productos más vendidos, las formas de pago y los motivos de no compra.
4. Para ver el horario y el recorrido en el mapa, toca el nombre de una persona.
5. En **Facturas** usa **PDF** para una sola o **Descargar todas en PDF**.

Los archivos que genera la aplicación llevan en el nombre el tipo, la fecha y a quién corresponden, sin tildes; por ejemplo `Factura_2026-12-15_Tienda-Sur_W1-7.pdf`. Los respaldos de la base siguen llamándose `cashflow_….dump`: no les cambies el nombre.

El encabezado de la factura toma el nombre, la dirección y el teléfono de **Ajustes → Negocio**. Sin teléfono, esa línea no sale: revisa esos datos antes de entregar facturas.

## Entregas

Sección **Entregas** del menú lateral. Tiene tres pestañas: **Entregas de la semana**, **Días y rutas** y **Agenda**.

### Fijar los días de entrega

1. Abre **Días y rutas**.
2. Marca el día o los días. Si en un día no alcanza el tiempo, marca varios: las tiendas se reparten.
3. Escoge quién entrega. Es uno de tus trabajadores; no hay que crear entregadores aparte, y también puede vender.
4. Pulsa **Entregar los…**

Se crean las rutas con las tiendas de ese trabajador. Abajo puedes cambiar el orden de visita (↑ y ↓). Si le asignas tiendas nuevas, vuelve a pulsar el botón. Con eso, las ventas de esas tiendas quedan programadas solas.

### Revisar la semana

**Entregas de la semana** muestra, por día, las entregas, el total y cuántas van entregadas, no entregadas o pendientes. **Para alistar** suma por producto lo que hay que cargar ese día.

Abajo, **Ventas recientes sin día de entrega** lista lo que no quedó programado. Puedes **Programar** una venta (día y ruta), **Añadir tienda a ruta…** o **Programar todas según la ruta**.

### Resultados

El vendedor marca en su celular **Entregado**, entregado en parte o **No entregado**. Lo no entregado vuelve a intentarse la semana siguiente. Una entrega sin marcar sigue en la agenda del celular hasta 30 días.

En **Entregas sin marcar** aparecen las de días anteriores que nadie marcó: usa **Marcar entregada** o **Quitar entrega**. Marcar no registra ningún cobro; eso se hace en **Cuentas**.

### Cuando la tienda pide algo más al entregar

El vendedor usa **Agregar a esta factura** y la misma venta cambia: sube el total y se descuenta el inventario. Si la venta era fiada, la diferencia pasa al fiado. El pedido para la próxima visita llega como una venta nueva.

## Inventario

### La pantalla principal

Arriba aparecen el **Valor del inventario** a costo, el **Valor potencial de venta** y dos tarjetas: **Por reponer** (existencias en el mínimo o por debajo) y **Agotados**. Toca una tarjeta para ver solo esos productos y vuelve a tocarla para quitar el filtro.

Si hay productos con **stock negativo** (se vendió más de lo registrado, por ejemplo porque una jornada del celular vendió sin existencias), aparece un aviso amarillo arriba con cuántos son y los primeros nombres, del más negativo al menos. Pulsa **Ver agotados** para verlos y corrige cada uno con una **Entrada** (si faltaba registrar una compra) o con un **Ajuste** tras contar.

### Faltantes: lo que se vendió sin tener

Como no hay un día fijo para surtir, el negativo se maneja como una deuda con los clientes que crece con las ventas. En **Inventario** pulsa la pestaña **Faltantes** (muestra entre paréntesis cuántos productos están en negativo).

Arriba verás cinco tarjetas: productos en negativo, unidades que se deben, cuántos **crecen esta semana**, lo **ya pedido que no ha llegado** y lo que **falta por pedir** (con el costo estimado). La tabla trae, por producto:

- **Se debe**: las unidades en negativo.
- **En negativo desde**: cuánto lleva sin interrupción.
- **Tendencia**: *Creciendo* (se vendió más esta semana que la anterior), *Estable* o *Sin ventas esta semana*.
- **Ya pedido**: unidades de pedidos hechos que aún no llegan, y el número del pedido.
- **Pedir**: la cantidad recomendada, editable. Es lo que se debe, más lo que se venderá en los días que elijas cubrir (7, 14 o 30), menos lo ya pedido. Nunca sale negativa.

Marca los productos y pulsa **Registrar pedido · no suma stock (N)**. Eso crea un pedido en estado *pedida* en **Proveedores → Compras**. **No sube el stock**: el negativo sigue ahí hasta que recibas la mercancía y la registres en esa misma pantalla; solo entonces sube. Mientras tanto, lo pedido se descuenta de la recomendación, para no pedir dos veces lo mismo.

Puedes buscar por nombre, marca, SKU o código de barras; ordenar por nombre, marca, categoría o fecha; filtrar por **Activos**, **Inactivos**, **Todos** y por categoría; y cambiar cuántos productos se muestran por página. **Limpiar filtros** vuelve a la vista completa.

### Categorías

La instalación ya **no trae categorías**: cada negocio crea las suyas. (Si venías de una versión anterior, las categorías de ejemplo que no tenían productos se retiran solas al actualizar; las que ya tenían productos se conservan.)

1. Pulsa **Categorías**.
2. Escribe el nombre y pulsa **Crear**.
3. Para cambiar un nombre, pulsa **Renombrar**, edítalo y pulsa **Guardar**.

### Crear un producto

1. Pulsa **+ Nuevo producto**.
2. Completa **Nombre** y **Categoría** (obligatorios) y, si quieres, **Marca**, **URL de imagen** y **Descripción**.
3. Pulsa **Crear producto**.
4. Abre el producto y agrega al menos una variante: sin variantes no tiene precio ni existencias.

Para dejar de usar un producto, pulsa **Editar** y cambia **Estado** a *Inactivo*.

### Variantes

En el producto pulsa **+ Nueva variante**.

Tabla: Campos de una variante
| Campo | Qué significa |
|---|---|
| SKU | Código interno propio (opcional). Si lo dejas vacío, el sistema asigna uno solo (`SKU-00012`) |
| Código de barras | Une el producto del computador con el del celular. **Generar código interno** crea uno |
| Precio | Precio de venta; debe ser mayor que 0 |
| Costo | Cuánto te cuesta; sirve para calcular el margen |
| Stock | Existencias iniciales; después solo cambia con movimientos y ventas |
| Stock mínimo | Cantidad a partir de la cual se avisa que hay que reponer |
| Atributos | Lo que distingue la variante, una línea `Clave: Valor`, por ejemplo `Color: Azul` |
| Permitir stock negativo | Viene en **Sí** por defecto. Permite sacar unidades aunque no haya existencias. Las ventas de jornadas entran siempre |
| Estado | Activo o inactivo |

Cada variante de un mismo producto necesita al menos un atributo que la distinga. Si el costo es mayor que el precio, la aplicación advierte que se vendería con pérdida.

### Presentaciones (cajas)

Una presentación es otra forma de comprar o vender una variante: caja, media caja, paquete… El stock siempre se guarda en **unidades**; una presentación solo dice cuántas unidades trae.

Se administran al **editar** una variante (sección de presentaciones de la ficha):

1. Pulsa para crear una presentación y escribe el **Nombre** (por ejemplo, *Caja*) y **Trae (unidades)**, de 2 a 100.000.
2. Marca lo que corresponda: **Se compra por esta presentación** y/o **Se vende**. En **Avanzado (precio, tipo)** puedes definir cómo se calcula el precio y ver una vista previa antes de guardar.
3. Pulsa **Guardar presentación**.

**El código para el celular es automático.** Ya no hay que escribirlo ni decidir nada: al marcar **Se vende**, el sistema le pone un código propio con la forma `PR` y un número (`PR15`, `PR16`…) que sube solo. Si ese texto ya lo usaba otro producto, variante o presentación, usa `PR15-2`, `PR15-3`… sin molestarte. Verás el resultado en la fila («código PR15») o «no se vende» si no la marcaste.

Un código ya puesto a mano se respeta. Y **un código ya publicado no cambia**: si la presentación ya se vendió o se envió a un celular, no se puede cambiar su código ni, si ya tiene ventas, sus unidades ni su tipo. En ese caso crea una presentación nueva y desactiva la anterior.

### Entrada por proveedor

En **Inventario**, el botón **Entrada por proveedor** abre el mismo formulario que **Proveedores → Compras → + Nueva compra**: es la misma compra con dos puertas de entrada. Se detalla en *Proveedores → Compras a proveedores*.

### Entrada, salida y ajuste

Tabla: Tipos de movimiento
| Botón | Cuándo usarlo | Qué pide |
|---|---|---|
| Entrada | Llegó mercancía | Cantidad y, opcional, costo y notas |
| Salida | Sacar unidades que no son una venta | Cantidad y motivo |
| Ajuste | El conteo físico no coincide | Stock real contado y motivo |

1. Pulsa el botón en la variante.
2. Completa los datos. La cantidad máxima por movimiento es 1.000.000.
3. En salida y ajuste pulsa **Continuar**, revisa y pulsa **Confirmar**. En entrada pulsa **Registrar entrada**.

Si pulsas dos veces o reintentas tras un error de conexión, la entrada o la salida **no se aplica dos veces**: cada formulario lleva una clave propia y la repetición se ignora. Para registrar otra entrada igual, cierra el formulario y ábrelo de nuevo.

Los motivos son: *Dañado*, *Perdido*, *Vencido*, *Robo*, *Uso interno*, *Corrección de conteo* y *Otro*. Si un ajuste **sube** las existencias, solo se admiten *Corrección de conteo* u *Otro*. Con *Otro* debes escribir una nota.

**Ejemplo.** El sistema dice que hay 12 unidades y al contar encuentras 10. Pulsa **Ajuste**, escribe `10` en **Stock real**, elige *Corrección de conteo* y confirma. El kardex guarda el antes (12), el después (10), quién lo hizo y cuándo.

En esta versión **no hay toma de inventario en el menú**: las diferencias se corrigen con **Ajuste**.

### Etiquetas y kardex

**Etiqueta** imprime de 1 a 100 copias con el código de barras. La variante debe tener código de barras. Cada etiqueta sale como una tira de la impresora de tickets.

El **Kardex de movimientos**, al final del producto, muestra fecha, tipo, cantidad, stock antes y después, costo, motivo, notas y usuario.

### Importar desde Excel

1. Pulsa **Importar desde Excel** y luego **Descargar plantilla**.
2. Llena la hoja `PRODUCTOS` sin cambiar los encabezados.
3. Pulsa **Seleccionar archivo .xlsx**. La aplicación analiza el archivo y muestra categorías, productos y variantes nuevas, filas omitidas y errores.
4. Si hay errores, corrige el archivo y usa **Cambiar archivo**. No se puede confirmar con errores.
5. Pulsa **Confirmar importación**. Antes de importar se guarda una copia de seguridad. No cierres la aplicación.

Tabla: Columnas de la plantilla de Excel
| Columna | Obligatoria | Regla |
|---|---|---|
| Producto | Sí | Nombre del producto |
| Marca | No | Texto |
| Categoría | Sí | Texto |
| Descripción | No | Texto |
| SKU | No | Las filas con SKU repetido se omiten |
| Código de barras | No | Necesario para enviarlo al celular |
| Precio | Sí | Número, 0 o mayor |
| Costo | No | Número, 0 o mayor |
| Stock | Sí | Entero, 0 o mayor |
| Stock mínimo | No | Entero, 0 o mayor |
| Atributos | No | `Clave: Valor`, separados por punto y coma |
| Permitir stock negativo | No (vacío = Sí) | `Sí` o `No` |

**Exportar a Excel** genera un archivo con las variantes activas, inactivas y con stock bajo.

## Sesión y avisos

La sesión se cierra sola tras 2 horas sin actividad. Los avisos de error se quedan en pantalla hasta que los cierras, y una ventana con datos escritos no se cierra al tocar fuera de ella.

## Historial de ventas

### Buscar una venta

Usa **Hoy**, **Ayer** o **7 días**, o filtra por **Estado**, **Desde**, **Hasta**, **N° venta** (por ejemplo `#12`), **Método de pago** y **Cliente**, y pulsa **Filtrar**. **Limpiar** quita los filtros. Arriba se muestra cuántas ventas hay y el total de las completadas.

Los estados son **Completada**, **Cancelada** y **Reembolsada**. Las ventas sin cobro aparecen como *Cortesía*.

### Ver el detalle

Toca una venta para ver sus productos, descuentos, pagos y cliente. Puedes:

- **Descargar factura PDF**, en vertical u horizontal (solo ventas completadas).
- **Reimprimir (COPIA)** el ticket en la impresora.
- **Asignar a cliente** o **Cambiar cliente**, y luego **Guardar cliente**. Sin cliente queda como *Consumidor final*.

### Devolver algunos productos

En **Devoluciones** pulsa **Nueva devolución**. Salen las ventas del último mes: elige una y escribe cuántos devuelve de cada producto. Luego escoge cómo se le responde:

- **Con dinero:** se registra lo que hay que devolverle (si la venta fue fiada, primero baja la deuda).
- **Con otro producto:** busca el que se lleva. El programa muestra la diferencia que paga o que le devuelves, y registra el producto nuevo como una venta.

### Anular o devolver

1. Abre la venta completada y pulsa **Anular / devolver**.
2. En **Operación** elige *Anulación* o *Devolución*.
3. Escribe el **Motivo** (hasta 200 caracteres).
4. Lee el aviso: el stock se repone y, si hubo pago en efectivo, indica cuánto devolver.
5. Pulsa **Confirmar**.

Una venta anulada o devuelta no se puede volver a anular.

## Clientes

### Registrar un cliente

1. Pulsa **Nuevo cliente**.
2. Escribe el **Nombre** (obligatorio, hasta 150 caracteres).
3. Opcionalmente completa **Tipo de documento** y **Número de documento** (van juntos), **Teléfono**, **Email**, **Dirección** y **Notas**.
4. En **Ubicación en el mapa**, haz clic donde queda el cliente. También puedes pulsar **Buscar la dirección en el mapa** (consulta OpenStreetMap con la dirección escrita; conviene incluir el municipio) y luego corregir el punto con un clic. **Quitar ubicación** lo borra.
5. Pulsa **Registrar cliente**.

Si el cliente no tiene ubicación, el formulario avisa: márcala en el mapa o escribe en **Notas** cómo llegar. La ubicación se usa en el mapa y viaja al celular del vendedor para que sepa a dónde ir (si no la pones, se usa la que el celular reportó en una jornada).

### Consultar y editar

En **Directorio** puedes buscar por nombre, documento, teléfono o email y filtrar por estado. La lista muestra compras, total comprado y última compra. Al abrir un cliente puedes **Editar**, **Desactivar** o **Reactivar**, y ver sus compras. Un cliente desactivado conserva su historial.

### Mapa y zonas

La pestaña **Mapa y zonas** muestra los clientes con ubicación (puntos naranja) y las rutas de los vendedores; el color identifica al vendedor asignado. Ya no hay municipios fijos. Toca un cliente para abrir su ficha. Debajo del mapa se listan los clientes **sin ubicación**, con su nota, para completarlos.

## Cuentas

**Cuentas** reúne en una sola pantalla dos cosas de sentido contrario. Arriba, dos tarjetas con totales que nunca se mezclan: **Me deben** (lo que los clientes deben al negocio) y **Debo** (lo que el negocio debe pagar). Cada tarjeta muestra su parte vencida en rojo y abre su pestaña. Debajo, dos pestañas:

Tabla: Pestañas de Cuentas
| Pestaña | Para qué sirve |
|---|---|
| **Por cobrar · Fiados** (la que se abre la primera vez) | Lo que te deben los clientes |
| **Por pagar · Deudas** | Lo que debe el negocio |

Cada pestaña muestra una insignia roja con el número de vencidos, y la pantalla recuerda la última pestaña que usaste. Los enlaces antiguos a Deudas o Fiados siguen funcionando.

### Por cobrar · Fiados

Un fiado nace cuando un vendedor vende **Fiado** (toda la venta o una parte) o **Al entregar** desde el celular; también puedes registrar uno a mano con **Nuevo fiado** (cliente, importe, fecha, vencimiento y nota).

- Tarjetas: **Saldo por cobrar**, **Vencido**, **Clientes con saldo** y **Abonado**, más la antigüedad del saldo por tramos.
- Filtros: **Cliente**, **Trabajador**, **Municipio** y **Estado** (*Con saldo*, *Vencidos*, *Saldados*, *Anulados* o *Todos*). **Por fiado** lista cada fiado; **Por cliente** los agrupa por cliente. **Exportar CSV** guarda lo que ves.
- Abre un fiado para ver sus abonos y registrar uno nuevo: **Importe del abono**, **Método** y **Nota**, y **Registrar abono**. Para corregir, **Anular** un abono o **Anular fiado** escribiendo el **motivo**.
- La marca **Por entregar** indica una venta que todavía tiene entrega programada: es normal que aún no la hayan pagado.
- **Dar por perdido** deja en cero el saldo de una deuda que ya no se va a cobrar; lo abonado se conserva y hay que escribir el motivo.
- Un celular nuevo, o quien tome la ruta, ve los fiados abiertos de sus tiendas y puede cobrarlos.
- Si hay más de 2.000 fiados, la lista muestra los primeros y avisa: afina los filtros.

**Abonos que llegan antes que su fiado.** Con varias jornadas o con una jornada partida en lotes, el abono de un cliente puede llegar antes que el fiado al que pertenece. El abono no se pierde: queda guardado como pendiente y, cuando llega ese fiado, se aplica solo.

### Por pagar · Deudas

Aquí se registran las **cuentas por pagar** del negocio.

### Registrar una deuda

1. Pulsa **Nueva deuda**.
2. Completa **Acreedor**, **Concepto**, **Categoría**, **Naturaleza**, **Importe original** y **Fecha de emisión** (no puede ser futura).
3. Opcionalmente agrega **Subcategoría**, **Fecha de vencimiento**, **Factura, contrato o referencia** y **Observaciones**.
4. Pulsa **Registrar deuda**.

Tabla: Categorías de deuda
| Categoría | Subcategorías sugeridas |
|---|---|
| Mantenimiento | Reparaciones, instalaciones, equipos, conservación del local |
| Operación del negocio | Mercancía, insumos, obligaciones operativas |
| Servicios y gastos fijos | Arriendo, electricidad, agua, internet, otros servicios |
| Otras obligaciones | Préstamos, compromisos varios |

Las naturalezas son *Operativa*, *Préstamo financiero*, *Impuestos* y *Otra*.

### Registrar pagos

1. Pulsa **Abonar**, o abre la deuda con **Ver** y pulsa **Registrar pago**.
2. Escribe el **Importe del pago** (o pulsa **Saldo total**), la **Fecha del pago**, entre la emisión y hoy, y el **Método de pago**: *Efectivo*, *Tarjeta*, *Transferencia*, *Cheque* u *Otro*.
3. Pulsa **Registrar pago**.

### Estados, edición y anulación

Tabla: Estados de una deuda
| Estado | Significado |
|---|---|
| Pendiente | Sin pagos |
| Pago parcial | Tiene abonos y saldo |
| Vencida | Pasó la fecha de vencimiento y queda saldo |
| Pagada | Saldo en cero |
| Anulada | Se anuló; queda en el historial |

- **Editar** permite corregir la deuda. El importe no se puede cambiar si hay pagos vigentes.
- Para anular un pago, usa **Anular** en su fila y escribe el motivo.
- **Anular deuda** solo se activa cuando no quedan pagos vigentes.
- **Historial de modificaciones y anulaciones** muestra lo ocurrido con la deuda.

La pantalla muestra además **Total pendiente**, **Vencido**, lo que está por vencer y las obligaciones activas, con filtros por texto, categoría, naturaleza, estado, vencimiento y fechas.

## Proveedores

### Registrar un proveedor

1. Pulsa **+ Nuevo proveedor**.
2. Escribe el **Nombre** (obligatorio) y, si quieres, persona de contacto, **Prioridad** (*Normal*, *Preferido* o *Urgente*), documento, teléfono, **WhatsApp**, email, ciudad, dirección, **Plazo de pago (días)** (0 es de contado), **Tiempo de entrega (días)**, **Días de visita o pedido** y **Notas**.
3. Pulsa **Registrar proveedor**.

### La ficha del proveedor

Tabla: Pestañas de la ficha de un proveedor
| Pestaña | Qué permite |
|---|---|
| Datos | Ver contacto y condiciones; editar, desactivar o reactivar |
| Categorías | Marcar qué categorías vende y pulsar **Guardar categorías** |
| Productos | **+ Enlazar productos**, marcar el preferido, guardar su SKU y notas, o **Quitar** el enlace |
| Reposición | Ver qué pedirle según las ventas y copiar el pedido |
| Deudas | Ver saldos con ese proveedor y abrirlos en **Deudas** |

Las deudas se relacionan por el nombre: el **Acreedor** de la deuda debe coincidir con el nombre del proveedor.

### Para llamar

La pestaña **Para llamar** agrupa por proveedor los productos que necesitan reposición. Elige cuántos días de ventas considerar (30, 60 o 90) y cuántos días cubrir (7, 14 o 30). **Solo urgentes** muestra agotados y críticos. En cada tarjeta puedes contactar al proveedor, **Copiar número**, **Copiar pedido** o **Ver ficha**. **Exportar CSV** guarda la tabla.

Tabla: Urgencia de reposición
| Urgencia | Cuándo |
|---|---|
| Agotado | No quedan existencias |
| Crítico | Al ritmo de ventas, lo que queda no alcanza para el tiempo de entrega (3 días si no se indicó) |
| Bajo | Hay que reponer, pero con menos prisa |

La cantidad sugerida busca cubrir el tiempo de entrega más los días elegidos, y como mínimo el doble del stock mínimo. Es una sugerencia: revísala.

Los productos sin proveedor enlazado aparecen como *Sin proveedor asignado*.

### Compras a proveedores: solo lo que ese proveedor vende

Para registrar mercancía que llegó con factura usa **Proveedores → Facturas de compra → + Nueva compra** o, desde **Inventario**, **Entrada por proveedor**. Es el mismo formulario.

- **Solo se pueden comprar productos vinculados al proveedor.** El selector «Agregar otro producto de este proveedor» ofrece únicamente los que ese proveedor ya tiene asignados. Si intentas registrar una compra con un producto que no es suyo, el sistema la rechaza **entera** y te dice cuáles productos sobran y cómo arreglarlo; no se guarda nada.
- Si falta un producto en la lista, pulsa **Vincular un producto a este proveedor**: eliges el producto, queda asignado al proveedor y se agrega a la compra.
- Cada fila tiene **✕ Quitar**. Quitar solo saca la fila de la pantalla: no toca stock ni deudas hasta que registres la compra. Si la fila ya tenía cantidad o costo, pide una confirmación breve en la misma fila (se cierra sola a los 6 segundos); si estaba en 0, la quita directo. Aparece un aviso con **Deshacer** durante unos segundos, y el producto quitado puede agregarse de nuevo. Lo quitado no cuenta en el total ni se envía.
- Las compras ya hechas no cambian, y anular una compra antigua sigue funcionando aunque después hayas desvinculado el producto.
- Un producto puede tener varios proveedores, y un proveedor varios productos.

### Asignar productos a un proveedor

En la ficha del proveedor, pestaña **Productos**, pulsa **+ Asignar productos**: busca por nombre, marca, SKU o código, marca varios y confírmalos.

### Importar proveedores desde una lista o CSV

Sirve para cargar proveedores y sus productos la primera vez. En **Proveedores** pulsa **Importar proveedores**.

1. Pega el texto o elige un archivo CSV/TXT. **Ver un ejemplo** pone uno de muestra.
2. El formato es una línea por proveedor: `proveedor,telefono,producto_codigo`. La primera línea puede ser un encabezado. Puedes separar con coma, punto y coma o tabulador, y poner varios códigos de producto en una celda separados con `|`. `producto_codigo` es el SKU o el código de barras **exacto** de la variante. Tope: 2.000 filas.
3. Pulsa **Vista previa**. No guarda nada: muestra por fila si el proveedor es nuevo o ya existe, si el producto queda vinculado o ya lo estaba, y los errores con su número de línea.
4. Si todo está bien, pulsa **Aplicar**. Es **todo o nada**: si una sola fila tiene error, no se guarda nada y se te muestran los errores para corregirlos.

Repetir la misma importación no duplica nada. Un proveedor que ya existe **no se modifica** (ni su teléfono): solo recibe los vínculos nuevos. Uno desactivado da error: reactívalo antes. Al terminar ves cuántos proveedores y vínculos se crearon y cuántos se omitieron.

### Compras (listas de pedido)

En **Compras** se arman listas de pedido.

1. Pulsa **+ Nueva lista**, escribe el **Título** (por ejemplo, *Pedido del lunes*) y pulsa **Crear**.
2. Usa **Agregar productos** o **Agregar todo lo recomendado**. Ajusta las cantidades.
3. Si quieres, escribe un **Texto libre** y pulsa **Guardar texto**.
4. Usa **Guardar PDF** (no incluye precios) o **Copiar pedido** para enviarlo.

Cuando llegue la mercancía:

1. Pulsa **Registrar compra recibida**.
2. Escribe la cantidad **Recibido** y el **Costo unitario pagado** de cada producto. El costo aparece con el actual: corrígelo con lo que pagaste.
3. Pulsa **Revisar** y luego **Confirmar recepción**.

Esto **suma al inventario y actualiza los costos, y no se puede deshacer**.

## Pago al personal

Está en **Trabajadores → Pago al personal**. Calcula, por período (semanal, quincenal o mensual), el sueldo base más la comisión de cada persona sobre lo que **vendió** (no sobre lo cobrado), descontando las devoluciones confirmadas de sus ventas. Con **Cerrar liquidación** guardas el período: una liquidación cerrada **no cambia** aunque después modifiques porcentajes o condiciones, y queda en el historial de pagos (también se exporta a PDF y CSV).

**Fiado pendiente.** Junto a cada persona puede aparecer «de lo cual fiado pendiente: $X». Es solo informativo: no cambia ningún cálculo.

### Ajuste por edición de una venta ya liquidada

Si un vendedor edita una venta que ya entró en una liquidación cerrada y tú aplicas esa edición, la liquidación vieja **no se reescribe**. La diferencia (el total nuevo menos el que tenía la venta) se suma, con su signo, a la base de comisión del **primer período de esa persona que se cierre después**. Lo ves en la columna **Ajustes por edición**, con la venta y la edición de referencia, ya desde la vista previa, y queda guardado en la liquidación.

Cosas que conviene saber:

- Solo nace un ajuste cuando la edición se **aplica** (por ejemplo, desde *En revisión* en Ediciones de ventas) y el período ya estaba cerrado. Una edición pendiente, rechazada o de un período abierto no genera ajuste.
- Si la misma venta se vuelve a editar antes de liquidar el ajuste, la edición nueva **reemplaza** al ajuste pendiente (no se cuenta dos veces).
- La comisión nunca es negativa: si un ajuste negativo es mayor que la base del período, la parte que sobra no se descuenta ni se arrastra, y la pantalla lo avisa.
- Si la venta se anula después, el ajuste deja de contar (se marca «venta anulada, no cuenta»). Si la persona no tiene comisión, el ajuste queda pendiente y se avisa.
- Anular una venta de un período ya liquidado no devuelve comisión.

## Reportes

### Elegir el período

Usa los períodos rápidos (**Últimos 7 días**, **Últimos 30 días**, **Últimos 90 días**, **Últimos 12 meses**, **Año actual**, **Año anterior**) o las fechas **Desde** y **Hasta**. La casilla **Comparar** muestra la diferencia con el período o el año anterior.

### Pestañas

Tabla: Contenido de cada pestaña de reportes
| Pestaña | Qué muestra |
|---|---|
| Resumen | Ventas, utilidad, margen, tickets, ticket promedio, unidades, métodos de pago, actividad por día y hora, cortesías, anuladas, reembolsadas y el recuadro de recomendaciones de IA |
| Productos | Más vendidos, ventas por categoría y productos sin movimiento |
| Inventario | Valorización, valor por categoría, rotación y alertas de stock |
| Obligaciones | Saldo por pagar, vencido, antigüedad, categorías, acreedores y próximos vencimientos |
| Trabajadores | Ventas del equipo y rendimiento por trabajador de los últimos 12 meses |

Varias tablas tienen **Exportar CSV**, que se abre con Excel.

Si aparece que hay tickets o productos *sin costo*, la utilidad y el valor del inventario están incompletos: registra el costo en cada variante. Si una sección falla, pulsa **Reintentar**.

## Auditoría

Es un registro de solo lectura. Toca un evento para ver quién lo hizo, cuándo, qué cambió (antes y después) y, si falló, el mensaje de error.

- Filtra por texto, **Módulo**, **Resultado** y **Periodo**; en **Más filtros**, por categoría, acción, tipo e id de entidad y orden.
- **Ver solo fallidos** aparece cuando hay eventos fallidos.
- **Actualizar** recarga la lista.
- En el detalle, **Ver operación completa** muestra los demás eventos de la misma operación.

## Ajustes

En las secciones del negocio, al cambiar algo aparece *Tienes cambios sin guardar*: pulsa **Guardar ajustes** o **Descartar cambios**.

### Mi negocio

Tabla: Ajustes del negocio
| Sección | Qué se configura |
|---|---|
| Negocio | Nombre (obligatorio), NIT o RUT, dirección, teléfono, correo y URL del logo |
| Dinero e impuestos | Moneda, decimales (0 o 2), nombre y tasa del impuesto |
| Ticket | Nombre de la impresora, encabezado, pie y qué datos se imprimen |
| Inventario | Umbral de stock bajo |
| Regional | Zona horaria, que define cuándo empieza y termina el día |
| Calendario comercial | Quincenas, primas, festivos y fechas especiales |

Los precios **ya incluyen el impuesto**: la tasa solo calcula cuánto del total corresponde a impuesto. Cambiar la moneda o los decimales no modifica los importes guardados, solo cómo se muestran.

En el calendario comercial, cada evento tiene nombre, tipo, repetición (una vez, cada año, cada mes o día de semana del mes) y días de preparación. Usa `-1` como día del mes para el último día.

### Apariencia

- **Temas:** cambia los colores en este equipo.
- **Tipografía y tamaño de letra:** en la misma sección eliges el tamaño (Pequeño 90 %, Normal, Grande 115 %, Muy grande 130 %) y la letra (Sistema, Segoe UI, Clásica con serifa, Redondeada, Monoespaciada, Alta legibilidad). Se aplica al instante, se guarda en este equipo y funciona con cualquier tema; **Restablecer** vuelve a Normal + Sistema.
- **Menú lateral:** oculta las secciones que no usas. **Ajustes** siempre queda visible.
- **Atajos:** pulsa **Asignar tecla** y presiona una letra, un número o de F1 a F12. No se activan mientras escribes.

### Usuarios

Todos los usuarios tienen el mismo acceso.

- **Cambiar mi contraseña:** escribe la actual y la nueva dos veces.
- **Crear usuario:** usuario, nombre y contraseña inicial.
- **Restablecer contraseña:** define una nueva para otra persona y entrégasela en persona.
- **Desactivar** y **Reactivar:** un usuario desactivado no puede entrar, pero su historial se conserva.

### Actualizaciones

1. Pulsa **Buscar actualizaciones**.
2. Si hay una, deja marcado **Hacer un backup antes de actualizar**.
3. Instala. La aplicación se cerrará unos segundos y se reiniciará.

Las actualizaciones vienen firmadas. Si falla, la versión actual sigue instalada.

### Asesor de IA

Es experimental y opcional. Actívalo, guarda la **Clave API de DeepSeek** y, si quieres, cambia el **Tope diario de tokens** (entre 1.000 y 1.000.000). Se envían cifras agregadas y alias, no nombres de productos, clientes ni acreedores. El consejo se pide en **Reportes → Resumen**, en el recuadro *Recomendaciones de IA*; puedes valorarlo como **Útil** o **No aplica**.

### Tutoriales y desarrollador

**Tutoriales** abre la capacitación. **Desarrollador** activa herramientas de diagnóstico técnico; úsalas solo si soporte lo pide.

## Impresora de tickets

La aplicación imprime tickets y etiquetas en una impresora térmica instalada en Windows con el controlador *Generic / Text Only*. El nombre inicial es `DIG58IIA`.

Para usar otra impresora:

1. En Windows, abre **Impresoras y escáneres** y copia el nombre exacto de la impresora.
2. En la aplicación, ve a **Ajustes → Ticket**.
3. Escribe el nombre en **Nombre de la impresora de tickets** (hasta 100 caracteres).
4. Pulsa **Guardar ajustes**.
5. Comprueba con **Reimprimir (COPIA)** en una venta del **Historial ventas**.

Si aparece *No se pudo abrir la impresora*, revisa que esté encendida, conectada y que el nombre coincida letra por letra. Si aparece *No hay una impresora configurada*, el campo está vacío. Al restaurar un respaldo de otro equipo, la impresora guardada se quita: escribe la de este.

## Copias de seguridad

Está en **Ajustes → Copias de seguridad**. Si no la configuras, puedes perder todo si el equipo se daña.

### Configuración inicial

1. En **Cifrado**, escribe la **Contraseña de cifrado** (mínimo 8 caracteres) y pulsa **Guardar**. **Anótala fuera del computador**: sin ella el respaldo cifrado no se puede recuperar. Si la cambias, los respaldos anteriores siguen necesitando la anterior.
2. En **Programación**, activa **Backup automático** y elige hora y días.
3. En **Destino y retención**, elige la carpeta (vacía usa `Documentos\CashFlow-Backups`) y cuántas copias diarias, semanales y mensuales conservar.
4. Pulsa **Guardar ajustes de backup**.
5. En **Backup con la app cerrada** pulsa **Activar**. Windows hará el respaldo aunque la app esté cerrada, mientras tu usuario tenga la sesión iniciada.
6. En **Copia fuera del equipo**, pulsa **Examinar…**, elige una USB, carpeta de red, OneDrive o Google Drive y pulsa **Guardar carpeta**. Se conservan las 10 copias más recientes.
7. Pulsa **Hacer backup ahora** y comprueba que aparece como *Correcto* en el **Historial**.

Si el equipo está apagado a la hora programada, el respaldo se hace poco después de abrir la aplicación.

### Copias automáticas de seguridad

La aplicación hace dos comprobaciones por su cuenta, sin que configures nada:

- **Copia antes de actualizar la base de datos.** Cuando una versión nueva trae cambios en la base, la aplicación hace una copia antes de aplicarlos. Queda en la carpeta de respaldos con un nombre como `cashflow_premigracion_v057_2026-12-21_103000.dump` (cifrada si tienes el cifrado activo) y se conservan las 5 últimas. **Si la copia falla, no se actualiza nada** y la aplicación te lo dice; no cambies de versión hasta resolverlo (por ejemplo, revisa la carpeta de respaldos y que PostgreSQL esté disponible) o llama a soporte.
- **Prueba de restauración semanal.** Una vez por semana la aplicación restaura el último respaldo en una base temporal, comprueba que se puede leer y la borra; tus datos reales no se tocan. El resultado queda en la **Auditoría**. Si la prueba **falla**, aparece un aviso rojo: *La última restauración de prueba de tu backup FALLÓ*. Haz un backup nuevo con **Hacer ahora** (se vuelve a probar al día siguiente) y, si el aviso sigue, llama a soporte. Un respaldo que no se puede restaurar no sirve.

### Envío por correo

Es opcional y usa Gmail.

1. Escribe la cuenta que envía y su **Contraseña de aplicación** (no es la contraseña normal de Gmail; se crea en la cuenta de Google, en *Seguridad*, con la verificación en dos pasos activada).
2. Activa el envío al terminar cada respaldo y, si quieres, el aviso cuando falle.
3. Guarda los ajustes, añade destinatarios con **Añadir destinatario** y pulsa **Enviar correo de prueba**.

### Restaurar

Restaurar **reemplaza los datos actuales** por los del respaldo.

1. Pulsa **Restaurar desde un backup…** y luego **Elegir archivo de backup…** (`.dump` o `.dump.enc`).
2. Si está cifrado, escribe la contraseña y pulsa **Continuar**.
3. Compara las columnas *En el backup* y *Ahora* (ventas, productos, clientes y deudas).
4. Escribe `RESTAURAR` y pulsa **Restaurar**. No cierres la aplicación.

Antes de reemplazar, se intenta guardar una copia de lo actual, y al terminar la aplicación se reinicia. Hay más detalle en el documento `RESTAURACION.md`.

## Problemas frecuentes

Tabla: Problemas frecuentes y soluciones
| Lo que pasa | Qué hacer |
|---|---|
| *El alquiler venció* o *Licencia no válida* | Pedir la renovación e importar el archivo de licencia |
| No conecta con la base de datos | Comprobar que PostgreSQL esté encendido y revisar usuario y contraseña |
| La sesión se cerró sola | Volver a entrar; ocurre tras 30 minutos sin actividad |
| *Algo salió mal en esta pantalla* | Pulsar **Reintentar**; si sigue, **Recargar la aplicación**. Los datos no se pierden. Avisar a soporte con el *Detalle técnico* |
| Al crear un trabajador quedó con un número («Ana 2») | Ya existía uno con ese nombre o ID; es el comportamiento esperado. Cámbialo con **Editar** si quieres |
| Una jornada de Drive se rechaza y el vendedor no sabe por qué | El motivo queda en un archivo junto a la jornada rechazada; el celular lo muestra. Corrige (por ejemplo, vincula el celular) y que la reenvíe |
| Un cambio no llegó al celular | Pulsar **Sincronizar ahora** en la tarjeta de Google Drive; si Drive estaba cerrado, se reintenta solo cada 15 minutos |
| *La última restauración de prueba de tu backup FALLÓ* | Hacer un backup nuevo con **Hacer ahora** y revisar la configuración; si sigue, llamar a soporte |
| La aplicación no se actualiza y dice que falló la copia previa | Revisar la carpeta de respaldos, el espacio libre y que PostgreSQL esté encendido; llamar a soporte antes de forzar nada |
| La jornada dice que el celular no está vinculado | Confirmar con el vendedor y vincular (o **Aceptar este celular**) |
| El botón **Agregar** de una jornada no se activa | Revisar el mensaje de firma del archivo |
| Faltan productos en el celular | Ponerles código de barras y enviar el inventario de nuevo |
| Ventas rechazadas al importar | Resolverlas en **Trabajadores → Ventas por resolver** |
| Un producto queda en negativo | Se vendió más de lo registrado: registrar la entrada que faltaba o hacer un ajuste |
| La utilidad parece baja o incompleta | Registrar el costo de las variantes |
| Aviso de días sin respaldo | Pulsar **Hacer ahora** y revisar la configuración |
| No imprime | Revisar la sección *Impresora de tickets* |

## Soporte

Contacto de soporte: 301 224 9460.

Al pedir ayuda, indica qué estabas haciendo, el texto exacto del mensaje y la fecha y hora. La **Auditoría** ayuda a encontrar lo ocurrido.
