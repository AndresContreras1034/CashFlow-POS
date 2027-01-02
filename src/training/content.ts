import { EXTRA_QUESTIONS } from './quizBank';

/** La capacitación es solo del computador: el celular tiene la suya, dentro de su propia app. */
export type Audience = 'pc';

export interface Lesson {
  title: string;
  /** Explicación en lenguaje sencillo. También es lo que lee la voz. */
  body: string;
  /** Pasos concretos, en orden. */
  steps?: string[];
  tip?: string;
}

export interface QuizQuestion {
  question: string;
  options: string[];
  /** Índice de la opción correcta. */
  answer: number;
  why: string;
}

export interface TrainingModule {
  id: string;
  audience: Audience;
  icon: string;
  title: string;
  minutes: number;
  goal: string;
  /** Pantalla donde se practica. */
  route: string;
  /** Tutorial guiado sobre la pantalla real. */
  tourId?: string;
  /** Archivo opcional en public/capacitacion/videos/. Si no existe, no se muestra. */
  video?: string;
  lessons: Lesson[];
  quiz: QuizQuestion[];
  /** Ids del glosario relacionados. */
  terms: string[];
}

const BASE_MODULES: TrainingModule[] = [
  {
    id: 'pc-inicio',
    audience: 'pc',
    icon: '🚀',
    title: 'Primeros pasos',
    minutes: 8,
    goal: 'Dejar el programa listo: licencia, datos del negocio, impuestos y personas con acceso.',
    route: '/settings',
    tourId: 'settings',
    video: 'pc-inicio.mp4',
    lessons: [
      {
        title: 'Qué hace este programa',
        body: 'Este programa es el puesto de control del administrador. No vende: las ventas las hacen tus vendedores en su celular y llegan aquí como jornadas. Desde el computador administras el inventario, a los trabajadores y sus rutas, revisas lo que vendió cada uno y mantienes las copias de seguridad.',
        tip: 'Si buscas dónde registrar una venta, no la hay en el computador: se hace en el celular y luego se recibe en Trabajadores.',
      },
      {
        title: 'Activa tu licencia',
        body: 'El programa necesita una licencia firmada para funcionar. La licencia se emite para tu equipo usando su ID de instalación, así que no sirve en otro computador.',
        steps: [
          'Abre el programa. Si no hay licencia, aparece la pantalla de activación con tu ID de instalación.',
          'Copia el ID y envíaselo a quien emite tu licencia.',
          'Cuando recibas el archivo de licencia, elígelo en la pantalla de activación.',
        ],
        tip: 'Guarda el archivo de licencia en un lugar seguro: lo necesitarás si reinstalas el programa.',
      },
      {
        title: 'Datos del negocio',
        body: 'En Ajustes → Negocio escribes el nombre, NIT o RUT, dirección, teléfono y correo. Esos datos salen en las facturas y tickets, y el operador que escribas aparecerá como autor en la auditoría.',
        steps: ['Abre Ajustes → Negocio.', 'Completa los datos y escribe el nombre del operador.', 'Guarda los cambios.'],
      },
      {
        title: 'Dinero e impuestos',
        body: 'En Ajustes → Dinero e impuestos eliges la moneda, los decimales y el nombre y la tasa del impuesto. Cambiar la moneda o los decimales no modifica los importes ya guardados: solo cambia cómo se muestran.',
        tip: 'Decide ahora si tus precios ya incluyen el impuesto. Cambiarlo después con ventas recibidas confunde los reportes.',
      },
      {
        title: 'Usuarios del programa',
        body: 'En Ajustes → Usuarios creas una cuenta para cada persona que entre al programa, con su usuario, su nombre y una contraseña inicial. Así la auditoría dice quién hizo cada cosa. Desde la misma pantalla puedes restablecer una contraseña o desactivar a alguien que ya no trabaja contigo, y cada persona cambia la suya en «Mi cuenta».',
        tip: 'No compartas una sola cuenta entre varias personas: perderías la trazabilidad.',
      },
    ],
    quiz: [
      {
        question: '¿Por qué una licencia no funciona en otro computador?',
        options: ['Porque caduca al copiarla', 'Porque se emite para el ID de instalación de un equipo', 'Porque necesita internet'],
        answer: 1,
        why: 'La licencia está firmada para el ID de instalación del equipo donde se activa.',
      },
      {
        question: '¿Dónde se registran las ventas a las tiendas?',
        options: ['En el computador, en Ventas', 'En el celular de cada vendedor', 'En Reportes'],
        answer: 1,
        why: 'El computador supervisa: las ventas se hacen en el celular y llegan como jornadas.',
      },
    ],
    terms: ['licencia', 'id-instalacion', 'iva-incluido', 'operador', 'jornada'],
  },
  {
    id: 'pc-inventario',
    audience: 'pc',
    icon: '📦',
    title: 'Productos e inventario',
    minutes: 10,
    goal: 'Crear productos con sus variantes y mantener el catálogo que ven los celulares.',
    route: '/inventory',
    tourId: 'inventory',
    video: 'pc-inventario.mp4',
    lessons: [
      {
        title: 'Producto y variante',
        body: 'Un producto es la idea general, por ejemplo “Camiseta”. Lo que realmente se vende y se cuenta son las variantes: Camiseta azul talla M, Camiseta roja talla L. Cada variante tiene su precio, su costo, su stock y su código de barras.',
        tip: 'Si tu producto no tiene tallas ni colores, crea una sola variante.',
      },
      {
        title: 'Crear un producto',
        body: 'Primero creas el producto y luego, desde su detalle, agregas las variantes.',
        steps: [
          'En Inventario pulsa «+ Nuevo producto» y completa nombre, categoría y marca.',
          'Abre el producto y pulsa «+ Nueva variante».',
          'Escribe precio, costo, stock mínimo, SKU y código de barras.',
          'Registra el stock inicial con una entrada.',
        ],
      },
      {
        title: 'Lo que ve el celular',
        body: 'Los productos, precios y existencias que guardas aquí se publican a los celulares a los pocos segundos de cada cambio, por la conexión con Drive. El vendedor vende con ese catálogo, por eso conviene que los precios y los códigos de barras estén correctos.',
        tip: 'El celular reconoce los productos por su código de barras: cárgalo en cada variante.',
      },
      {
        title: 'Importar y exportar con Excel',
        body: 'Para cargar muchos productos usa «Importar desde Excel» con la plantilla de inventario. También puedes usar «Exportar a Excel» para revisar o respaldar todo el inventario en un archivo .xlsx.',
        tip: 'Importa primero pocos productos de prueba para confirmar que las columnas están bien.',
      },
      {
        title: 'Buscar, filtrar y activar',
        body: 'La búsqueda mira todo el inventario, no solo la página visible, y filtra por nombre, marca, SKU o código. Los productos inactivos no se venden, pero conservan su historial.',
        steps: ['Filtra por categoría o por nivel de stock (normal, bajo, agotado).', 'Usa el aviso de stock bajo para saber qué reponer.'],
      },
    ],
    quiz: [
      {
        question: '¿Qué tiene su propio stock y código de barras?',
        options: ['El producto', 'La variante', 'La categoría'],
        answer: 1,
        why: 'El stock, el precio y el código de barras se llevan por variante.',
      },
      {
        question: 'Un producto ya no se vende pero quieres conservar su historial. ¿Qué haces?',
        options: ['Lo borras', 'Lo dejas inactivo', 'Le pones stock negativo'],
        answer: 1,
        why: 'Un producto inactivo no se vende, pero su historial se mantiene.',
      },
    ],
    terms: ['variante', 'sku', 'codigo-barras', 'stock', 'stock-minimo', 'costo', 'margen'],
  },
  {
    id: 'pc-stock',
    audience: 'pc',
    icon: '🧮',
    title: 'Stock, ajustes y faltantes',
    minutes: 9,
    goal: 'Mover y corregir el stock sin perder la trazabilidad, y saber qué se debe a las tiendas.',
    route: '/inventory',
    video: 'pc-stock.mp4',
    lessons: [
      {
        title: 'Entradas, salidas y ajustes',
        body: 'En el detalle de cada producto, en la fila de cada variante, hay tres acciones: Entrada suma unidades, Salida las descuenta y Ajuste deja el stock en un valor exacto. Cada una pide un motivo y queda registrada en el kardex.',
        tip: 'Usa «Ajuste» solo para corregir; para recibir mercancía usa «Entrada», así el historial cuenta lo que realmente pasó.',
      },
      {
        title: 'Corregir diferencias con un ajuste',
        body: 'Si al contar la mercancía el stock físico no coincide con el del sistema, la corrección se hace con un Ajuste sobre esa variante: escribes la cantidad real y el motivo. No hay una pantalla aparte para contar: cada diferencia se corrige en el producto que la tiene.',
        steps: [
          'Abre el producto y busca la variante.',
          'Pulsa «Ajuste» y escribe la cantidad que realmente hay.',
          'Escribe el motivo y confirma: queda en el kardex.',
        ],
      },
      {
        title: 'El kardex',
        body: 'El kardex es el historial de un producto: todas las entradas, salidas, ventas recibidas y ajustes, con fecha, motivo y quién los hizo. Si el stock no cuadra, ahí está la explicación.',
      },
      {
        title: 'Faltantes: el stock en negativo',
        body: 'Las ventas del celular entran aunque no haya existencias en el sistema: el stock queda en negativo y se avisa. En Inventario → Faltantes ves esos productos como una deuda con las tiendas: cuántas unidades se deben, desde cuándo, si la cifra crece cada semana, cuánto está ya pedido y cuánto falta por pedir. Más abajo, «En cero o bajo el mínimo» lista lo que conviene reponer antes de que llegue a negativo.',
        steps: [
          'Abre Inventario y entra en la pestaña «Faltantes».',
          'Elige cuántos días de ventas quieres cubrir además de lo que se debe (7, 14 o 30).',
          'Marca los productos que vas a pedir y pulsa «Registrar pedido».',
        ],
        tip: '«Registrar pedido» solo anota lo pedido y no sube el stock: el stock sube cuando recibes la mercancía con una entrada o desde Proveedores → Compras.',
      },
      {
        title: 'Presentaciones: caja, media caja, un cuarto',
        body: 'Es opcional y por producto. En la ficha del producto, pestaña «Presentaciones», defines cuántas unidades trae cada presentación (por ejemplo una caja de 12 y una media caja de 6). El stock sigue contándose en unidades: cuando un vendedor vende una media caja desde el celular, aquí se descuentan 6 unidades. El precio sale de una regla que tú eliges —proporcional al precio de la unidad, proporcional al precio de la caja con un ajuste en %, o un precio manual— y ves el resultado antes de guardar.',
        steps: [
          'Abre el producto y entra en la pestaña «Presentaciones».',
          'Pulsa «+ Nueva presentación», elige el tipo y escribe cuántas unidades contiene.',
          'Elige cómo se calcula el precio y revisa la vista previa.',
          'Deja marcada «Se vende» si quieres que el celular la venda: el código se asigna solo.',
        ],
        tip: 'Si cambias el precio de la unidad o de la caja, pulsa «Recalcular precios»: muestra qué cambiaría y solo aplica si confirmas. Los productos sin presentaciones se venden igual que siempre.',
      },
    ],
    quiz: [
      {
        question: 'Llegó mercancía del proveedor. ¿Qué registras?',
        options: ['Un ajuste', 'Una entrada', 'Una salida'],
        answer: 1,
        why: 'La entrada suma unidades y deja claro en el kardex que fue una recepción.',
      },
      {
        question: 'Al contar, falta mercancía respecto al sistema. ¿Cómo corriges la diferencia?',
        options: ['Con un ajuste en esa variante, con su motivo', 'Borrando el producto', 'No se puede corregir'],
        answer: 0,
        why: 'Las diferencias se corrigen con un Ajuste: deja el stock en el valor real y queda en el kardex.',
      },
    ],
    terms: ['entrada', 'ajuste', 'kardex', 'stock', 'faltante', 'pedido-hecho'],
  },
  {
    id: 'pc-historial',
    audience: 'pc',
    icon: '🧾',
    title: 'Historial, anulaciones y facturas',
    minutes: 6,
    goal: 'Encontrar cualquier venta recibida, reimprimirla o descargar su factura, y corregir errores de forma segura.',
    route: '/sales-history',
    tourId: 'sales-history',
    video: 'pc-historial.mp4',
    lessons: [
      {
        title: 'Encontrar una venta',
        body: 'Aquí aparecen las ventas que llegaron de los celulares. Usa los botones Hoy, Ayer o 7 días, o filtra por estado, fechas, número de venta (#12 o T-000012), método de pago o cliente. Arriba ves cuántas ventas hay y el total de las completadas.',
      },
      {
        title: 'Reimprimir, factura y cliente',
        body: 'Al abrir una venta puedes reimprimir el ticket (sale marcado como COPIA), descargar la factura PDF de una venta completada y asignar o cambiar el cliente.',
      },
      {
        title: 'Anular o devolver',
        body: '«Anular / devolver» repone el stock y, si la venta tenía efectivo, te indica cuánto se devuelve. Eliges si es una anulación o una devolución, y siempre pide escribir un motivo. No se puede deshacer.',
        tip: 'Antes de anular, confirma que es la venta correcta: revisa el número y el total.',
      },
    ],
    quiz: [
      {
        question: '¿Qué hace el sistema al anular una venta?',
        options: ['Nada con el stock', 'Repone el stock', 'Borra el producto'],
        answer: 1,
        why: 'Anular o devolver repone el stock de la venta.',
      },
    ],
    terms: ['anulacion', 'reembolso'],
  },
  {
    id: 'pc-devoluciones',
    audience: 'pc',
    icon: '↩️',
    title: 'Devoluciones',
    minutes: 4,
    goal: 'Registrar lo que un cliente devuelve de una venta, sin tocar la venta original y con el stock al día.',
    route: '/returns',
    lessons: [
      {
        title: 'Registrar una devolución',
        body: 'Una devolución siempre va ligada a una venta. Busca la venta por su número, por cliente o por fechas, escribe cuántas unidades regresan de cada producto (nunca más de lo vendido menos lo ya devuelto) y elige el motivo. El valor devuelto se calcula con el mismo precio y descuento con que se vendió (la app no maneja IVA).',
        steps: ['Pulsa «Nueva devolución» y busca la venta.', 'Escribe la cantidad de cada producto y elige su destino.', 'Revisa el valor devuelto y pulsa «Confirmar devolución».'],
        tip: 'Si un producto llegó dañado o vencido, elige «Merma»: no vuelve al stock.',
      },
      {
        title: 'Anular y consultar',
        body: 'Al registrar puedes elegir la ruta y el entregador reales (los creas en Entregas); el programa no acepta una ruta o entregador que no existan. Además, las devoluciones confirmadas se descuentan de la comisión de la persona que hizo la venta. La lista permite filtrar por fechas, ruta, entregador y motivo, ver los totales y exportar a CSV o PDF. Una devolución confirmada solo se anula con un motivo, y solo si el stock que repuso sigue ahí. La venta original nunca cambia, y mientras tenga devoluciones confirmadas no se puede anular.',
      },
      {
        title: 'Informes de devolución de vendedores',
        body: 'Cuando un vendedor avisa desde el celular que una tienda devolvió producto, el informe llega con su jornada y aparece en Devoluciones → «Informes de vendedores», con un contador de pendientes. Un informe es solo un aviso: no mueve stock ni dinero. Puedes marcarlo atendido, descartarlo con una nota, o crear la devolución real desde él: el formulario se abre con la tienda, el motivo y los productos como sugerencia, y tú eliges la venta y las cantidades. Si algún informe llegó con datos inválidos, la jornada se importa igual y el informe queda en la lista de rechazados con su motivo.',
        steps: ['Abre Devoluciones → «Informes de vendedores».', 'Pulsa un informe pendiente para ver productos y motivo.', 'Elige «Crear devolución desde este informe», busca la venta y confirma las cantidades.'],
        tip: 'Si el informe no corresponde a nada, descártalo con una nota: queda en la auditoría.',
      },
    ],
    quiz: [
      {
        question: 'Un cliente devuelve productos vencidos. ¿Qué destino eliges?',
        options: ['Vuelve al stock', 'Merma', 'Ninguno'],
        answer: 1,
        why: 'Lo vencido no se puede volver a vender: va a merma y el stock no sube.',
      },
      {
        question: '¿Cuánto se puede devolver de un producto vendido?',
        options: ['Lo que se quiera', 'Hasta lo vendido menos lo ya devuelto', 'Solo la venta completa'],
        answer: 1,
        why: 'El programa rechaza devolver más de lo disponible; se permiten varias devoluciones parciales.',
      },
    ],
    terms: ['anulacion'],
  },
  {
    id: 'pc-clientes',
    audience: 'pc',
    icon: '👥',
    title: 'Clientes y deudas',
    minutes: 7,
    goal: 'Llevar el directorio de clientes (las tiendas de la ruta) y controlar lo que el negocio debe pagar.',
    route: '/customers',
    tourId: 'customers',
    video: 'pc-clientes.mp4',
    lessons: [
      {
        title: 'Directorio de clientes',
        body: 'Registra nombre, documento, teléfono y correo, y su ubicación. Las tiendas que visitan tus vendedores salen de este directorio, y los cambios se publican a los celulares a los pocos segundos. En «Mapa y zonas» ves dónde está cada cliente. Un cliente inactivo no se puede asignar a ventas nuevas. El municipio se elige de una lista (Bogotá, Girardot, Melgar, Tocaima, Apulo, La Mesa, Tena, Mesitas del Colegio, San Antonio del Tequendama y algunos vecinos); una tienda nueva arranca con el último que usaste, o Bogotá, y no es obligatorio. Si falta uno, elige «Otro…», escríbelo y, si quieres, añádelo a tu lista. «Unificar municipios» (arriba) muestra primero qué direcciones cambiarían, p. ej. «melgar » → «Melgar», y solo las cambia cuando pulsas «Aplicar».',
      },
      {
        title: 'Cuentas: lo que te deben y lo que debes',
        body: 'La entrada «Cuentas» del menú reúne dos cosas opuestas. Arriba ves dos totales: «Me deben» (los fiados de tus clientes) y «Debo» (las deudas del negocio); lo vencido sale en rojo. Debajo hay dos pestañas: «Por cobrar · Fiados» (se abre por defecto) y «Por pagar · Deudas». La página recuerda la última pestaña que usaste. Si antes entrabas por Deudas o Fiados, tus atajos de teclado y enlaces siguen llevándote a la pestaña correcta.',
        tip: 'Tocar la tarjeta «Me deben» o «Debo» abre su pestaña.',
      },
      {
        title: 'Deudas del negocio (Cuentas → Por pagar)',
        body: 'En «Por pagar · Deudas» llevas lo que el negocio debe: a quién, cuánto queda, cuándo vence y qué abonos has hecho. Las tarjetas «Vencido» y «Próximo a vencer» filtran la lista con un clic.',
        steps: ['Pulsa «Nueva deuda» y completa acreedor, concepto, monto y fechas.', 'Cuando pagues algo, registra un abono desde la fila o el detalle.'],
        tip: 'Revisa «Vencido» al empezar la semana: es lo primero que conviene pagar.',
      },
    ],
    quiz: [
      {
        question: 'Pagaste una parte de una deuda. ¿Qué registras?',
        options: ['Una deuda nueva', 'Un abono', 'Una anulación'],
        answer: 1,
        why: 'El abono reduce el saldo pendiente sin cerrar la deuda.',
      },
    ],
    terms: ['deuda', 'abono', 'ruta'],
  },
  {
    id: 'pc-proveedores',
    audience: 'pc',
    icon: '🚚',
    title: 'Proveedores y reposición',
    minutes: 7,
    goal: 'Saber a quién pedirle cada producto, armar el pedido y recibir la mercancía.',
    route: '/suppliers',
    tourId: 'suppliers',
    video: 'pc-proveedores.mp4',
    lessons: [
      {
        title: 'Directorio de proveedores',
        body: 'Registra contacto, documento, prioridad (normal, preferido o urgente) y condiciones de entrega y pago. Vincula cada producto a su proveedor desde su ficha.',
      },
      {
        title: 'Panel «Para llamar»',
        body: 'Muestra los proveedores con productos por reponer. Desde cada tarjeta puedes llamar, escribir por WhatsApp o correo y copiar el pedido ya armado.',
        tip: 'Los productos «Sin proveedor» no aparecen aquí: vincúlalos para que la reposición los incluya.',
      },
      {
        title: 'Compras',
        body: 'En la pestaña Compras llevas tus listas de pedido: creas una lista, agregas productos y, cuando llega la mercancía, la recibes. Al recibirla, el stock sube y lo que estaba anotado como pedido en Faltantes se descuenta.',
      },
      {
        title: 'Registrar una compra a proveedor',
        body: 'Cuando te llega una factura sin lista previa, entra a Proveedores → «Facturas de compra» y pulsa «+ Nueva compra». Elige el proveedor, la fecha y, si quieres, el número de factura. Busca cada producto por nombre, SKU o código de barras y escribe la cantidad y el costo unitario: el total se calcula solo. Al confirmar, el stock sube, el costo del producto se actualiza con el promedio ponderado y, si la dejas «Pendiente de pago», se crea la deuda con ese proveedor en Deudas.',
        steps: [
          'Proveedores → Facturas de compra → + Nueva compra.',
          'Elige proveedor y fecha; el número de factura es opcional.',
          'Busca y agrega los productos con su cantidad y costo unitario.',
          'Marca si ya la pagaste o si queda pendiente y pulsa «Confirmar compra».',
        ],
        tip: 'Solo puedes agregar productos que ya existen en Inventario. Si te equivocaste, abre la compra y pulsa «Anular compra»: el stock se descuenta de nuevo, pero solo si no se vendió ya parte de esa mercancía.',
      },
    ],
    quiz: [
      {
        question: '¿Qué muestra el panel «Para llamar»?',
        options: ['Clientes con deudas', 'Proveedores con productos por reponer', 'Ventas del día'],
        answer: 1,
        why: 'Reúne a los proveedores a los que conviene contactar hoy para reponer stock.',
      },
    ],
    terms: ['stock-minimo', 'entrada', 'faltante'],
  },
  {
    id: 'pc-reportes',
    audience: 'pc',
    icon: '📊',
    title: 'Reportes y auditoría',
    minutes: 8,
    goal: 'Leer cómo va el negocio, comparar a tus vendedores y revisar quién hizo qué.',
    route: '/reports',
    tourId: 'reports',
    video: 'pc-reportes.mp4',
    lessons: [
      {
        title: 'Elegir el periodo',
        body: 'Primero eliges el periodo con los botones rápidos (Últimos 7, 30 o 90 días, 12 meses, Año actual o Año anterior) o con las fechas Desde y Hasta, y luego la pestaña. Puedes marcar «Comparar» para ver la variación contra el periodo anterior. Los reportes se actualizan solos cuando llegan ventas del celular.',
      },
      {
        title: 'Las pestañas',
        body: 'Resumen muestra ventas, evolución y métodos de pago. Productos ordena por unidades, ingresos o ganancia. Inventario muestra el valor del stock y las alertas. Obligaciones muestra a quién le debes y qué vence pronto.',
      },
      {
        title: 'Ventas por vendedor',
        body: 'La pestaña Trabajadores reúne lo vendido por cada vendedor en el periodo elegido, para comparar rendimientos entre ellos. Para ver el detalle de un día (recorrido, facturas, por qué no compraron) ve a Trabajadores → Ventas por día.',
      },
      {
        title: 'Auditoría',
        body: 'La auditoría es un registro de solo lectura con ventas recibidas, anulaciones, cambios de stock y cambios de trabajadores. Filtra por módulo, resultado o fechas, y usa «Solo errores» para detectar problemas.',
        tip: 'Si algo no cuadra, busca en la auditoría el evento exacto: dice quién, cuándo y qué cambió.',
      },
    ],
    quiz: [
      {
        question: '¿Se puede editar un evento de la auditoría?',
        options: ['Sí, el administrador', 'No, es de solo lectura', 'Solo el mismo día'],
        answer: 1,
        why: 'Nadie puede editar la auditoría: por eso sirve como evidencia.',
      },
    ],
    terms: ['auditoria', 'margen', 'costo', 'deuda'],
  },
  {
    id: 'pc-trabajadores',
    audience: 'pc',
    icon: '🧭',
    title: 'Trabajadores, tiendas y rutas',
    minutes: 9,
    goal: 'Crear los perfiles de tus vendedores, asignarles tiendas, vincular sus celulares y revisar sus jornadas.',
    route: '/workers',
    video: 'pc-trabajadores.mp4',
    lessons: [
      {
        title: 'Las secciones de Trabajadores',
        body: 'La pantalla Trabajadores tiene siete secciones: Recepción de jornadas (lo que llega de los celulares y la conexión con Drive), Ventas por resolver, Equipo (los perfiles), Tiendas y rutas, Ventas por día, Cierre semanal y Pago al personal.',
      },
      {
        title: 'Perfiles de vendedores',
        body: 'En Equipo pulsa «＋ Crear trabajador» y escribe el ID, el nombre completo y el cargo. El ID debe coincidir exactamente con el que tiene el celular del vendedor, porque con él se reconocen sus jornadas. Cada tarjeta muestra lo vendido en 7 días, sus visitas, cuántas terminaron en venta, si su celular está en línea y sus jornadas recientes.',
        steps: [
          'Pulsa «＋ Crear trabajador» y escribe ID, nombre y cargo.',
          'En su tarjeta, abre «Más ⋯» y elige «Generar archivo de configuración»: es el archivo que cargas en su celular.',
          'Para darlo de baja, Editar y desmarca «Activo»; «Eliminar trabajador» pide pasar sus tiendas a otro vendedor.',
        ],
        tip: 'Si escribes un ID o un nombre que ya existe, el sistema lo numera («Ana 2») y te avisa: puedes cambiarlo con Editar.',
      },
      {
        title: 'Tiendas y rutas',
        body: 'En Tiendas y rutas ves todas las tiendas, filtradas por vendedor, y puedes buscar por tienda o municipio. Abre una tienda para ver su última visita y elegir el «Vendedor encargado». Si la tienda ya era de otro vendedor, al elegir el nuevo se reasigna. «Solo por recuperar» deja solo las tiendas cuya última visita no terminó en compra.',
        tip: 'Una tienda creada desde el celular queda en la ruta del vendedor que la creó, salvo que tú ya se la hayas asignado a otro.',
      },
      {
        title: 'Ausencias y jornadas pendientes',
        body: 'En Recepción de jornadas, el seguimiento por día muestra los últimos 10 días de cada vendedor: Recibida, Llegó tarde, Falta o No trabajó. En «Pendientes» aparecen los días sin jornada; si ese día no trabajó, pulsa «No trabajó» para no contarlo como pendiente.',
      },
      {
        title: 'Ventas por día',
        body: 'Aquí eliges el equipo completo o un vendedor y ves el detalle de cada día: quién vendió, productos más vendidos, cómo pagaron, por qué no compraron, el recorrido en el mapa y las facturas del día, que puedes descargar en PDF.',
      },
      {
        title: 'Cierre semanal',
        body: 'Elige una semana (lunes a domingo) y un vendedor, o todo el equipo, y verás una fila por día con ventas, total, visitas, tiendas visitadas y con compra, ausencias y jornadas pendientes o por importar. Abajo están el total de la semana y la comparación con la anterior. Si falta importar un día o hay jornadas con ventas por resolver, un aviso amarillo te dice que la cifra es parcial: resuélvelo antes de darla por final. Puedes descargarla en PDF o en CSV para Excel.',
        tip: 'Es solo de lectura: no cambia ventas ni inventario. Una semana sin jornadas muestra «Sin jornadas esta semana».',
      },
      {
        title: 'Pago al personal',
        body: 'En «Pago al personal» eliges el período (semanal, quincenal o mensual) y ves, por persona, su sueldo del período, todas las ventas completadas y no anuladas que hizo en ese período, las devoluciones confirmadas de esas ventas, el porcentaje de comisión, la comisión y el total a pagar. La comisión se calcula sobre el total de las ventas menos las devoluciones (la app no maneja IVA). Primero abre «Condiciones de pago» y escribe el sueldo base de cada persona, si recibe comisión y el porcentaje (hay uno general, pero cada quien puede tener el suyo): al principio todo está en cero. Si el período es más corto que el del sueldo, se prorratea, y tú ajustas cómo: en «Prorrateo del sueldo» eliges días comerciales fijos (por defecto semana 7, quincena 15, mes 30; puedes cambiarlos) o los días reales del calendario del período, y una vista previa te muestra qué pasa con un sueldo mensual de 1.500.000 pagado por quincena. Cuando el período termina, «Cerrar liquidación» guarda una foto con la fórmula, el porcentaje y el prorrateo usados: si después cambias el porcentaje o el prorrateo, lo ya cerrado no cambia. Luego «Marcar pagada» anota la fecha y una nota.',
        steps: [
          'Abre «Condiciones de pago» y escribe sueldo base, comisión y porcentaje de cada persona.',
          'Elige el período y revisa los avisos amarillos: si faltan jornadas por importar o resolver, la cifra es parcial.',
          'Con el período ya terminado, pulsa «Cerrar liquidación» y descarga el PDF o el CSV.',
          'Cuando pagues, usa «Marcar pagada» en el historial.',
        ],
        tip: 'Solo cuentan las ventas que llegan con su trabajador (las jornadas importadas del celular). Si hay ventas del período sin trabajador, un aviso te dice cuántas son y por cuánto: no entran en ninguna comisión.',
      },
    ],
    quiz: [
      {
        question: '¿Qué debe coincidir entre el perfil del computador y el celular?',
        options: ['El nombre completo', 'El ID del trabajador', 'El color de la ruta'],
        answer: 1,
        why: 'El ID es lo que relaciona las jornadas del celular con su perfil.',
      },
      {
        question: 'Un vendedor no trabajó el martes. ¿Qué haces para que no figure como pendiente?',
        options: ['Borras su perfil', 'Pulsas «No trabajó» en Pendientes', 'Esperas a que llegue su archivo'],
        answer: 1,
        why: 'Marcar «No trabajó» registra la ausencia y ese día deja de contar como pendiente.',
      },
    ],
    terms: ['jornada', 'ruta', 'visita', 'ausencia'],
  },
  {
    id: 'pc-entregas',
    audience: 'pc',
    icon: '🛵',
    title: 'Entregadores y rutas de entrega',
    minutes: 5,
    goal: 'Crear entregadores, armar las rutas de cada día de la semana y programar la entrega de las ventas.',
    route: '/deliveries',
    lessons: [
      {
        title: 'Entregadores y vendedores no son lo mismo',
        body: 'En Entregas → Entregadores registras a quien lleva los pedidos: nombre, teléfono, vehículo y una nota. No usa celular de ventas ni aparece en Trabajadores. Para dejar de usar a alguien, desactívalo: si todavía lleva rutas activas, el sistema te pide pasarlas a otro entregador primero.',
      },
      {
        title: 'Rutas por día de la semana',
        body: 'En «Rutas por día» armas la plantilla semanal: cada día puede tener varias rutas, cada una con su nombre, su entregador y sus tiendas en el orden de visita.',
        steps: [
          'Pulsa «＋ Nueva ruta», elige el día, escribe el nombre y el entregador.',
          'En la ruta pulsa «Tiendas», busca y agrega las tiendas; usa ↑ ↓ para ordenarlas y guarda.',
          'Para cambiar de entregador, elígelo en la lista de la propia ruta.',
        ],
        tip: 'Una ruta que ya tiene ventas asignadas no se puede borrar: desactívala y se conserva el historial.',
      },
      {
        title: 'Día de entrega de las ventas',
        body: 'Las ventas de tiendas que están en una ruta quedan programadas solas para su siguiente día de entrega. En «Entregas de la semana» ves cada día con sus rutas, cuántas entregas van hechas y el total; «Para alistar» suma por producto lo que hay que cargar. Abajo están las ventas que no quedaron programadas: «Programar», «Añadir tienda a ruta…» o «Programar todas según la ruta».',
        tip: 'Programar una entrega no cambia el valor de la venta ni el inventario; las ventas anuladas no cuentan.',
      },
      {
        title: 'Si piden algo más al entregar',
        body: 'El vendedor usa «Agregar a esta factura»: la misma venta cambia, sube el total y se descuenta el inventario; si era fiada, la diferencia pasa al fiado. El pedido para la próxima visita llega como una venta nueva. Lo no entregado se intenta la semana siguiente, y lo que nadie marca sale en el celular como atrasado hasta 30 días.',
        tip: 'En Cuentas, la marca «Por entregar» indica una venta que todavía tiene la entrega pendiente.',
      },
      {
        title: 'Agenda semanal por trabajador',
        body: 'En Entregas → Agenda eliges un trabajador y ves la semana lunes a domingo. Cada día tiene tres cosas: visitas a tiendas, pendientes escritos a mano («cobrar factura a X») y las entregas, que no se escriben: salen de las rutas por día y de las ventas con entrega programada (hoy y los 6 días siguientes). Una misma tienda puede estar en varios días, pero una sola vez por día.',
        steps: [
          'Elige el trabajador. Las tiendas disponibles son las que tiene asignadas en Trabajadores.',
          'En el día, elige la tienda y pulsa «＋ Visita», o escribe un pendiente y pulsa «＋ Pendiente».',
          'Ordena con ↑ ↓ o arrastrando; ✕ quita. Cada cambio se guarda al momento.',
          'Para repetir un día, elige «Copiar a…» otro día (con «Reemplazar» el destino queda igual).',
        ],
        tip: 'Para que un entregador reciba su agenda en el celular, vincúlalo a un trabajador en esa misma pantalla. Después de cada entrega el celular devuelve el resultado, y lo ves en «Entregas de la semana» como entregada, no entregada (con motivo) o pendiente.',
      },
    ],
    quiz: [
      {
        question: 'Un entregador tiene rutas activas y quieres desactivarlo. ¿Qué haces primero?',
        options: ['Borrar sus rutas', 'Pasar sus rutas a otro entregador', 'Nada: se desactiva solo'],
        answer: 1,
        why: 'El sistema no deja desactivar a un entregador con rutas activas: primero se reasignan.',
      },
      {
        question: '¿Puedes programar una venta del lunes en una ruta de los miércoles?',
        options: ['Sí, la ruta no importa', 'No: la ruta debe ser del mismo día de la semana', 'Solo si la venta es grande'],
        answer: 1,
        why: 'Cada ruta pertenece a un día de la semana; el sistema avisa si el día elegido no coincide.',
      },
      {
        question: 'Quieres que Ana visite la misma tienda el lunes y el jueves. ¿Qué haces?',
        options: ['Es imposible: una tienda solo va un día', 'Agregas la visita en el lunes y en el jueves de su agenda', 'Duplicas la tienda como cliente'],
        answer: 1,
        why: 'Una tienda puede estar en varios días de la agenda; lo único que no se permite es repetirla el mismo día.',
      },
      {
        question: 'Una ruta ya tiene ventas asignadas y no la usarás más. ¿Qué haces?',
        options: ['Borrarla', 'Desactivarla', 'Quitarle el entregador y borrarla'],
        answer: 1,
        why: 'Con ventas asignadas no se puede borrar; desactivarla conserva el historial.',
      },
    ],
    terms: ['ruta'],
  },
  {
    id: 'pc-drive',
    audience: 'pc',
    icon: '☁️',
    title: 'Recibir jornadas: conexión con Drive',
    minutes: 10,
    goal: 'Conectar el computador con Drive, traer las jornadas de los celulares, aceptar celulares y resolver rechazos.',
    route: '/workers',
    video: 'pc-drive.mp4',
    lessons: [
      {
        title: 'Cómo viajan las ventas',
        body: 'El celular sube sus ventas a Drive por internet y el computador las trae por conexión directa. No necesitas «Google Drive para escritorio» ni una carpeta en el equipo. El computador revisa Drive cada 30 segundos y publica a los celulares el inventario, los productos y las tiendas pocos segundos después de cada cambio. Las jornadas nunca entran solas: tú las revisas y las confirmas.',
      },
      {
        title: 'Conectar con Drive',
        body: 'En Trabajadores → Recepción de jornadas está la tarjeta «Google Drive». Allí escribes la dirección del script (la que empieza por https://script.google.com y termina en /exec) y la clave del script. La clave se guarda solo en el Administrador de credenciales de Windows; en pantalla solo verás «Clave guardada».',
        steps: [
          'Escribe la dirección del script y la clave del script.',
          'Pulsa «Probar conexión» y espera el resultado.',
          'Si todo está bien, pulsa «Guardar».',
          'Para cambiarla más adelante, abre «Ajustes de Drive»; allí también está «Quitar conexión».',
        ],
        tip: 'Al guardar de nuevo puedes dejar la clave vacía para conservar la que ya hay guardada.',
      },
      {
        title: 'Sincronizar y traer jornadas',
        body: 'Con el programa abierto, el computador revisa Drive cada 30 segundos y guarda solo las jornadas de los celulares que ya reconoce: verás el aviso «Llegaron n venta(s) del celular y ya están guardadas». «Sincronizar ahora» publica el inventario a los celulares y revisa de una vez. Si hay jornadas detenidas (por ejemplo un celular que aún no has vinculado), el botón «Traer de Drive (n nuevas)» las muestra en la pantalla «Revisa antes de agregar», con el vendedor, el día, las visitas y el total de cada una, y el efecto sobre el inventario.',
        steps: [
          'Deja el programa abierto: lo que llega de celulares reconocidos se guarda solo.',
          'Si ves «Traer de Drive (n nuevas)», púlsalo y revisa cada jornada: estado, firma y aviso de inventario.',
          'Pulsa «Agregar» para guardarlas. Lo que falle queda en «Ventas por resolver».',
        ],
        tip: 'Si lo que ves no es lo esperado, pulsa «Cancelar»: no se guarda nada.',
      },
      {
        title: 'Vincular celulares con un código',
        body: 'En Ajustes → Sincronización, tras registrar este PC en el relé (la dirección ya viene escrita), los celulares usan Drive y el relé a la vez y nada se duplica. Para un celular nuevo eliges al trabajador y pulsas «Crear código de vinculación»: sale un código que empieza por CFP1. (7 días, hasta 3 celulares). Lo copias y se lo mandas al trabajador por un medio privado; él lo pega en su celular y queda vinculado SOLO, aunque este PC esté apagado: no hay que aceptar nada, sus ventas suben y este PC las importa al volver. Si el código se filtra o ya no lo necesitas, «Revocar» (los celulares ya vinculados siguen funcionando). Si pierden un celular, revócalo en la lista de celulares. Arriba verás alertas claras: relé sin respuesta (desde cuándo), cuota al 70 %, base reiniciada, ventas sin importar, invitación por caducar y celular vinculado.',
        steps: [
          'Ajustes → Sincronización: elige al trabajador y pulsa «Crear código de vinculación».',
          'Pulsa «Copiar código» y envíaselo por un medio privado (WhatsApp directo).',
          'En el celular, el trabajador pega el código: queda vinculado y recibe su agenda y configuración.',
          'Si el código se filtra o el celular se pierde: «Revocar» la invitación o el celular.',
        ],
        tip: 'El código se muestra una sola vez y no se guarda: si lo pierdes, revócalo y crea otro. Un trabajador puede tener hasta 3 celulares activos.',
      },
      {
        title: 'Firma y vincular celulares',
        body: 'Cada jornada llega firmada por el celular, y solo se aceptan las de celulares vinculados. La primera jornada de un celular nuevo muestra el botón «Vincular este celular» con su huella: confirma con el vendedor que es su celular y vincúlalo. Si el celular se reinstaló o llega con otra clave, no se acepta solo: aparece «Aceptar este celular». En la sección «Celulares vinculados» (dentro de Herramientas manuales) puedes ver los vinculados, revocar uno y marcar «Exigir firma en todas las jornadas».',
        tip: 'Acepta un celular con otra clave solo si sabes que es el del vendedor (por ejemplo, lo reinstaló). Si no lo esperabas, no lo aceptes.',
      },
      {
        title: 'Ventas por resolver y rechazos',
        body: 'Si una venta de una jornada no se pudo guardar, queda en Trabajadores → Ventas por resolver con el motivo y un consejo. «Reintentar» vuelve a probarla (por ejemplo, después de corregir un producto) y «Descartar…» la elimina escribiendo un motivo, que queda en la auditoría. Si el dato es inválido en el archivo, el celular debe corregirlo. Los archivos rechazados se cuentan como «En cuarentena» en Ajustes de Drive.',
        tip: 'Una venta que llega sin existencias sí se guarda: deja el stock en negativo y aparece en Inventario → Faltantes.',
      },
    ],
    quiz: [
      {
        question: '¿Dónde se guarda la clave del script de Drive?',
        options: ['En el Administrador de credenciales de Windows', 'En un archivo de texto en el escritorio', 'En la base de datos, visible para todos'],
        answer: 0,
        why: 'La clave queda solo en el Administrador de credenciales; en pantalla solo se muestra «Clave guardada».',
      },
      {
        question: 'Un celular llega con otra clave distinta a la vinculada. ¿Qué pasa?',
        options: ['Se acepta solo', 'Pide «Aceptar este celular»', 'Se borran sus ventas'],
        answer: 1,
        why: 'Un celular con otra clave no se acepta solo: tú decides si es el del vendedor.',
      },
    ],
    terms: ['drive', 'firma', 'vincular-celular', 'huella', 'venta-por-resolver', 'jornada'],
  },
  {
    id: 'pc-respaldos',
    audience: 'pc',
    icon: '🛟',
    title: 'Copias de seguridad y restauración',
    minutes: 6,
    goal: 'Proteger los datos del negocio y saber restaurarlos si el equipo falla.',
    route: '/settings',
    video: 'pc-respaldos.mp4',
    lessons: [
      {
        title: 'Hacer y programar copias',
        body: 'En Ajustes → Copias de seguridad ves el estado de la última copia y puedes pulsar «Hacer backup ahora». En «Programación» activas la copia automática, y en «Destino y retención» eliges dónde se guarda y cuántas conservar. También puedes cifrarla con contraseña y enviarla por correo.',
        steps: ['Abre Ajustes → Copias de seguridad.', 'Activa la copia programada y revisa el destino.', 'Pulsa «Hacer backup ahora» para tener una copia de hoy.', 'Guarda una copia también fuera del equipo.'],
        tip: 'Una copia que está solo en el mismo computador no te protege de un daño del disco.',
      },
      {
        title: 'Copias automáticas de seguridad del programa',
        body: 'Antes de aplicar una actualización que cambia la base de datos, el programa hace su propia copia, y una vez por semana comprueba que el último backup se puede restaurar en una base temporal. Si algo falla, aparece un aviso y queda en la auditoría.',
      },
      {
        title: 'Restaurar desde un backup',
        body: 'En la misma pantalla, la sección «Restaurar» abre «Restaurar desde un backup…». Eliges el archivo (.dump o .dump.enc), escribes la contraseña si está cifrado, comparas lo que hay en el backup con lo que hay ahora y escribes la palabra de confirmación. Antes de restaurar se guarda una copia de la base actual y, al terminar, la aplicación se reinicia.',
        tip: 'Restaurar reemplaza los datos actuales por los del backup: revisa bien la fecha y las cantidades de la tabla antes de confirmar.',
      },
    ],
    quiz: [
      {
        question: '¿Dónde conviene guardar una copia de seguridad?',
        options: ['Solo en el mismo computador', 'También fuera del equipo', 'No hace falta guardarla'],
        answer: 1,
        why: 'Si el disco se daña, la copia que estaba en el mismo equipo se pierde con él.',
      },
      {
        question: 'Vas a restaurar un backup. ¿Qué haces antes de confirmar?',
        options: ['Nada, restauro directo', 'Reviso la fecha y las cantidades del backup frente a las actuales', 'Apago el computador'],
        answer: 1,
        why: 'La pantalla compara el backup con los datos actuales: revisarla evita reemplazar datos más nuevos.',
      },
    ],
    terms: ['backup', 'licencia'],
  },
];

/** Los módulos con su evaluación completa (las preguntas base más las del banco). */
export const TRAINING_MODULES: TrainingModule[] = BASE_MODULES.map(module => ({
  ...module,
  quiz: [...module.quiz, ...(EXTRA_QUESTIONS[module.id] ?? [])],
}));

export function modulesFor(audience: Audience): TrainingModule[] {
  return TRAINING_MODULES.filter(module => module.audience === audience);
}

export function getModule(id: string): TrainingModule | undefined {
  return TRAINING_MODULES.find(module => module.id === id);
}
