import type { IconName } from './icons';
import { EXTRA_QUESTIONS } from './quizBank';

export type Audience = 'pc' | 'movil';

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
  icon: IconName;
  title: string;
  minutes: number;
  goal: string;
  /** Pantalla donde se practica. */
  route: string;
  /** Tutorial guiado sobre la pantalla real (solo escritorio). */
  tourId?: string;
  /** Archivo opcional en public/capacitacion/videos/. Si no existe, no se muestra. */
  video?: string;
  lessons: Lesson[];
  quiz: QuizQuestion[];
  /** Ids del glosario relacionados. */
  terms: string[];
}

const BASE_MODULES: TrainingModule[] = [
  /* ============================================================== ESCRITORIO */
  {
    id: 'pc-inicio',
    audience: 'pc',
    icon: 'rocket',
    title: 'Primeros pasos',
    minutes: 8,
    goal: 'Dejar el programa listo para vender: licencia, datos del negocio, impuestos y copia de seguridad.',
    route: '/settings',
    tourId: 'settings',
    video: 'pc-inicio.mp4',
    lessons: [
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
        body: 'En Ajustes → Negocio escribes el nombre, NIT o RUT, dirección, teléfono y correo. Esos datos salen en el ticket y en las facturas, y en la pestaña Usuarios creas a cada persona que usará la caja, con su rol y su PIN.',
        steps: ['Abre Ajustes → Negocio.', 'Completa los datos y guarda los cambios.', 'En Ajustes → Usuarios crea un usuario para cada persona.'],
      },
      {
        title: 'Dinero e impuestos',
        body: 'En Ajustes → Dinero e impuestos eliges la moneda, los decimales y el nombre y la tasa del impuesto. Cambiar la moneda o los decimales no modifica los importes ya guardados: solo cambia cómo se muestran.',
        tip: 'Decide ahora si tus precios ya incluyen el impuesto. Cambiarlo después con ventas hechas confunde los reportes.',
      },
      {
        title: 'Tu copia de seguridad',
        body: 'La copia de seguridad es lo que te salva si el computador falla. En Ajustes → Backup puedes programarla y guardarla.',
        steps: ['Abre Ajustes → Backup.', 'Activa la copia automática.', 'Haz una copia manual y guárdala también fuera del equipo.'],
        tip: 'Una copia que está solo en el mismo computador no te protege de un daño del disco.',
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
        question: '¿Dónde conviene guardar una copia de seguridad?',
        options: ['Solo en el mismo computador', 'También fuera del equipo', 'No hace falta guardarla'],
        answer: 1,
        why: 'Si el disco se daña, la copia que estaba en el mismo equipo se pierde con él.',
      },
    ],
    terms: ['licencia', 'id-instalacion', 'backup', 'iva-incluido', 'operador'],
  },
  {
    id: 'pc-inventario',
    audience: 'pc',
    icon: 'box',
    title: 'Productos e inventario',
    minutes: 10,
    goal: 'Crear productos con sus variantes y mantener el catálogo ordenado.',
    route: '/inventory',
    tourId: 'inventory',
    video: 'pc-inventario.mp4',
    lessons: [
      {
        title: 'Producto y variante',
        body: 'Un producto es la idea general, por ejemplo “Camiseta”. Lo que realmente vendes y cuentas son las variantes: Camiseta azul talla M, Camiseta roja talla L. Cada variante tiene su precio, su costo, su stock y su código de barras.',
        tip: 'Si tu producto no tiene tallas ni colores, crea una sola variante.',
      },
      {
        title: 'Crear un producto',
        body: 'Primero creas el producto y luego, desde su detalle, agregas las variantes.',
        steps: [
          'En Inventario pulsa “Nuevo producto” y completa nombre, categoría y marca.',
          'Abre el producto y pulsa “Nueva variante”.',
          'Escribe precio, costo, stock mínimo, SKU y código de barras.',
          'Registra el stock inicial con una entrada.',
        ],
      },
      {
        title: 'Importar y exportar con Excel',
        body: 'Para cargar muchos productos usa la plantilla de inventario en Excel. También puedes exportar todo el inventario a un archivo .xlsx para revisarlo o respaldarlo.',
        tip: 'Importa primero pocos productos de prueba para confirmar que las columnas están bien.',
      },
      {
        title: 'Buscar, filtrar y activar',
        body: 'La búsqueda mira todo el inventario, no solo la página visible, y filtra por nombre, marca, SKU o código. Los productos inactivos no se venden, pero conservan su historial.',
        steps: ['Filtra por categoría o por nivel de stock (normal, bajo, agotado).', 'Usa la alerta de stock bajo para saber qué reponer.'],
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
    icon: 'calc',
    title: 'Control del stock',
    minutes: 8,
    goal: 'Mover y corregir el stock sin perder la trazabilidad, y hacer un conteo físico.',
    route: '/stocktake',
    tourId: 'stocktake',
    video: 'pc-stock.mp4',
    lessons: [
      {
        title: 'Entradas, salidas y ajustes',
        body: 'En el detalle de cada producto hay tres acciones. Entrada suma unidades, salida las descuenta y ajuste deja el stock en un valor exacto. Cada una pide un motivo y queda registrada en el kardex.',
        tip: 'Usa “Ajuste” solo para corregir; para recibir mercancía usa “Entrada”, así el historial cuenta lo que realmente pasó.',
      },
      {
        title: 'El kardex',
        body: 'El kardex es el historial de un producto: todas las entradas, salidas, ventas y ajustes, con fecha, motivo y quién los hizo. Si el stock no cuadra, ahí está la explicación.',
      },
      {
        title: 'Toma de inventario',
        body: 'Cuentas el stock físico sin ver el del sistema. Al terminar revisas las diferencias y las aplicas todas juntas. Lo que no cuentes no se modifica.',
        steps: [
          'Abre “Toma de inventario” y elige contar todo o una categoría.',
          'Escanea los productos o escribe la cantidad contada.',
          'Finaliza y revisa sobrantes y faltantes.',
          'Aplica las diferencias: quedan en el kardex como “corrección de conteo”.',
        ],
        tip: 'Mientras cuentas, evita vender esos productos. Aplicar el conteo no se puede deshacer.',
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
        question: 'Durante la toma de inventario, ¿qué pasa con lo que no contaste?',
        options: ['Queda en cero', 'No se modifica', 'Se borra'],
        answer: 1,
        why: 'Solo se ajustan las variantes que contaste.',
      },
    ],
    terms: ['entrada', 'ajuste', 'kardex', 'toma-inventario', 'stock'],
  },
  {
    id: 'pc-ventas',
    audience: 'pc',
    icon: 'cart',
    title: 'Vender',
    minutes: 10,
    goal: 'Cobrar una venta de principio a fin, con varias formas de pago y sin errores.',
    route: '/sales',
    tourId: 'sales',
    video: 'pc-ventas.mp4',
    lessons: [
      {
        title: 'El flujo de una venta',
        body: 'Una venta tiene cuatro pasos: agregar productos al carrito, elegir cliente (opcional), definir el pago y confirmar. Puedes vender con o sin turno de caja abierto.',
        steps: [
          'Escanea el código de barras o escribe nombre, SKU o código y pulsa Enter.',
          'Ajusta cantidades con − y +, o aplica descuento por línea.',
          'Elige el cliente, o déjalo vacío para “Consumidor final”.',
          'Define el pago y confirma la venta.',
        ],
        tip: 'Atajos: F2 va al escáner, F4 al efectivo recibido y F9 confirma la venta.',
      },
      {
        title: 'Formas de pago',
        body: 'Puedes cobrar en efectivo, tarjeta o transferencia, y dividir el pago en varias formas. Con efectivo, escribe lo que entrega el cliente y el sistema calcula el vuelto. La venta solo se puede confirmar cuando los pagos cubren exactamente el total.',
      },
      {
        title: 'Ventas en espera',
        body: 'Si llega otro cliente a mitad de una venta, guarda el carrito en espera y retómalo después. Máximo 5 en esta terminal. Una venta en espera no está registrada ni reserva stock.',
        tip: 'Si se cierra el programa con ventas en espera, revisa que sigan ahí antes de dar por perdido un pedido.',
      },
      {
        title: 'Venta de cortesía',
        body: 'Para regalar productos: el total queda en $0 y es obligatorio escribir el motivo. Descuenta stock y queda marcada como cortesía en el historial.',
      },
    ],
    quiz: [
      {
        question: 'El total es $18.500 y el cliente entrega $20.000 en efectivo. ¿Cuánto es el vuelto?',
        options: ['$1.000', '$1.500', '$2.000'],
        answer: 1,
        why: '20.000 − 18.500 = 1.500. El sistema lo calcula solo al escribir el efectivo recibido.',
      },
      {
        question: '¿Una venta en espera descuenta stock?',
        options: ['Sí, en cuanto se guarda', 'No, hasta que se confirme', 'Solo si es de cortesía'],
        answer: 1,
        why: 'Una venta en espera no está registrada y no reserva stock.',
      },
    ],
    terms: ['carrito', 'vuelto', 'venta-espera', 'cortesia', 'codigo-barras'],
  },
  {
    id: 'pc-historial',
    audience: 'pc',
    icon: 'receipt',
    title: 'Historial, anulaciones y devoluciones',
    minutes: 6,
    goal: 'Encontrar cualquier venta, reimprimirla y corregir errores de forma segura.',
    route: '/sales-history',
    tourId: 'sales-history',
    video: 'pc-historial.mp4',
    lessons: [
      {
        title: 'Encontrar una venta',
        body: 'Usa los botones Hoy, Ayer o 7 días, o filtra por estado, fechas, número de venta (#12 o T-000012), método de pago, turno o cliente. Arriba ves cuántas ventas hay y el total de las completadas.',
      },
      {
        title: 'Reimprimir y asignar cliente',
        body: 'Al abrir una venta puedes reimprimir el ticket (sale marcado como COPIA) y asignar o cambiar el cliente.',
      },
      {
        title: 'Anular o devolver',
        body: 'Anular o devolver repone el stock y, si hubo efectivo, lo saca del turno actual. Siempre pide escribir un motivo y no se puede deshacer.',
        tip: 'Antes de anular, confirma que es la venta correcta: revisa el número y el total.',
      },
    ],
    quiz: [
      {
        question: '¿Qué hace el sistema al anular una venta?',
        options: ['Nada con el stock', 'Repone el stock', 'Borra el producto'],
        answer: 1,
        why: 'Anular o devolver repone el stock y devuelve el efectivo del turno actual.',
      },
    ],
    terms: ['anulacion', 'reembolso', 'cortesia', 'turno'],
  },
  {
    id: 'pc-caja',
    audience: 'pc',
    icon: 'cash',
    title: 'Caja y turnos',
    minutes: 8,
    goal: 'Abrir y cerrar la caja con el arqueo cuadrado.',
    route: '/cash',
    tourId: 'cash',
    video: 'pc-caja.mp4',
    lessons: [
      {
        title: 'Abrir el turno',
        body: 'Un turno es el periodo entre abrir y cerrar la caja. Para abrirlo escribes el monto inicial con el que empiezas. Desde ese momento las ventas en efectivo suman solas al turno.',
        steps: ['Entra con tu usuario y tu PIN.', 'Abre el turno con el monto inicial.'],
      },
      {
        title: 'Movimientos manuales',
        body: 'Si entra o sale dinero que no es una venta, por ejemplo pagar un domicilio, regístralo como movimiento manual con una nota que explique el motivo.',
      },
      {
        title: 'Informe X',
        body: 'El Informe X es una foto de cómo va el turno abierto. No lo cierra: úsalo cuando quieras revisar la caja.',
      },
      {
        title: 'Cerrar con arqueo',
        body: 'Al terminar, cuenta el efectivo real y escríbelo. El sistema lo compara con lo esperado y genera el Informe Z con la diferencia.',
        tip: 'Cuenta el efectivo antes de mirar lo que espera el sistema: así el arqueo es honesto.',
      },
    ],
    quiz: [
      {
        question: '¿Qué informe NO cierra el turno?',
        options: ['Informe X', 'Informe Z', 'Ambos lo cierran'],
        answer: 0,
        why: 'El Informe X es solo una consulta. El Informe Z se genera al cerrar.',
      },
      {
        question: 'Pagas un domicilio con dinero de la caja. ¿Cómo lo registras?',
        options: ['No se registra', 'Como movimiento manual con nota', 'Como una venta'],
        answer: 1,
        why: 'Todo dinero que sale sin ser una venta se registra como movimiento manual.',
      },
    ],
    terms: ['turno', 'arqueo', 'informe-x', 'informe-z', 'movimiento-manual', 'operador'],
  },
  {
    id: 'pc-clientes',
    audience: 'pc',
    icon: 'users',
    title: 'Clientes y deudas',
    minutes: 7,
    goal: 'Llevar el directorio de clientes y controlar lo que el negocio debe pagar.',
    route: '/customers',
    tourId: 'customers',
    video: 'pc-clientes.mp4',
    lessons: [
      {
        title: 'Directorio de clientes',
        body: 'Registra nombre, documento, teléfono y correo. Al asociar un cliente a una venta, quedan guardadas sus compras. Un cliente inactivo no se puede asignar a ventas nuevas.',
      },
      {
        title: 'Deudas del negocio',
        body: 'En Deudas llevas lo que el negocio debe: a quién, cuánto queda, cuándo vence y qué abonos has hecho. Las tarjetas “Vencido” y “Próximo a vencer” filtran la lista con un clic.',
        steps: ['Pulsa “Nueva deuda” y completa acreedor, concepto, monto y fechas.', 'Cuando pagues algo, registra un abono desde la fila o el detalle.'],
        tip: 'Revisa “Vencido” al empezar la semana: es lo primero que conviene pagar.',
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
    terms: ['deuda', 'abono'],
  },
  {
    id: 'pc-proveedores',
    audience: 'pc',
    icon: 'truck',
    title: 'Proveedores y reposición',
    minutes: 6,
    goal: 'Saber a quién pedirle cada producto y qué falta reponer.',
    route: '/suppliers',
    tourId: 'suppliers',
    video: 'pc-proveedores.mp4',
    lessons: [
      {
        title: 'Directorio de proveedores',
        body: 'Registra contacto, documento, prioridad (normal, preferido o urgente) y condiciones de entrega y pago. Vincula cada producto a su proveedor desde su ficha.',
      },
      {
        title: 'Panel “Para llamar”',
        body: 'Muestra los proveedores con productos por reponer. Desde cada tarjeta puedes llamar, escribir por WhatsApp o correo y copiar el pedido ya armado.',
        tip: 'Los productos “Sin proveedor” no aparecen aquí: vincúlalos para que la reposición los incluya.',
      },
    ],
    quiz: [
      {
        question: '¿Qué muestra el panel “Para llamar”?',
        options: ['Clientes con deudas', 'Proveedores con productos por reponer', 'Ventas del día'],
        answer: 1,
        why: 'Reúne a los proveedores a los que conviene contactar hoy para reponer stock.',
      },
    ],
    terms: ['stock-minimo', 'entrada'],
  },
  {
    id: 'pc-reportes',
    audience: 'pc',
    icon: 'chart',
    title: 'Reportes y auditoría',
    minutes: 7,
    goal: 'Leer cómo va el negocio y revisar quién hizo qué.',
    route: '/reports',
    tourId: 'reports',
    video: 'pc-reportes.mp4',
    lessons: [
      {
        title: 'Elegir el periodo',
        body: 'Primero eliges el periodo (Hoy, Ayer, 7 o 30 días, este mes o el anterior, o un rango propio) y luego la pestaña. Puedes comparar con el periodo anterior para ver la variación.',
      },
      {
        title: 'Las pestañas',
        body: 'Resumen muestra ventas, evolución y métodos de pago. Productos ordena por unidades, ingresos o ganancia. Inventario muestra el valor del stock y las alertas. Obligaciones muestra a quién le debes y qué vence pronto.',
      },
      {
        title: 'Auditoría',
        body: 'La auditoría es un registro de solo lectura con ventas, anulaciones, cambios de stock y caja. Filtra por módulo, resultado o fechas, y usa “Solo errores” para detectar problemas.',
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
    icon: 'compass',
    title: 'Trabajadores y rutas (administrador)',
    minutes: 6,
    goal: 'Crear los perfiles de tus vendedores, asignarles tiendas y revisar sus jornadas.',
    route: '/workers',
    video: 'pc-trabajadores.mp4',
    lessons: [
      {
        title: 'Perfiles y tiendas',
        body: 'Cada vendedor tiene un perfil con ID, nombre y cargo. El ID debe coincidir exactamente con el que el vendedor escribe en su celular, porque con él se reconocen sus archivos. Asigna a cada vendedor las tiendas de su ruta.',
        steps: ['Pulsa “Crear trabajador” y escribe ID, nombre y cargo.', 'Abre su perfil y marca las tiendas de su recorrido.'],
        tip: 'Si una tienda ya pertenece a otro vendedor, al marcarla se reasigna.',
      },
      {
        title: 'Jornadas',
        body: 'Cuando un vendedor cierra su jornada en el celular, te entrega un archivo. Impórtalo en “Jornadas, consolidados y facturas” para ver sus ventas, visitas y facturas del día. Los perfiles se guardan en este equipo; las jornadas importadas se conservan mientras la aplicación esté abierta.',
      },
    ],
    quiz: [
      {
        question: '¿Qué debe coincidir entre el perfil del escritorio y el celular?',
        options: ['El nombre completo', 'El ID del trabajador', 'El color de la ruta'],
        answer: 1,
        why: 'El ID es lo que relaciona los archivos del celular con su perfil.',
      },
    ],
    terms: ['jornada', 'ruta', 'visita'],
  },

  /* ================================================================== CELULAR */
  {
    id: 'movil-inicio',
    audience: 'movil',
    icon: 'phone',
    title: 'Tu celular de vendedor',
    minutes: 4,
    goal: 'Registrarte y conocer las pestañas de la app.',
    route: '/workers',
    video: 'movil-inicio.mp4',
    lessons: [
      {
        title: 'Registro inicial',
        body: 'La primera vez escribes tu nombre completo, igual que lo tiene tu administrador, y tocas Conectar con Drive. Con eso se reconocen tus ventas, tus informes y las tiendas de tu ruta.',
        tip: 'Revisa tus datos antes de guardar: después no se pueden cambiar desde la app.',
      },
      {
        title: 'Las pestañas',
        body: 'Abajo tienes seis pestañas: Inicio con tu resumen, Vender, Inventario, Historial, Visitas y Jornada. Todo funciona sin internet porque los datos viven en tu celular.',
      },
    ],
    quiz: [
      {
        question: '¿Necesitas internet para vender?',
        options: ['Sí, siempre', 'No, los datos están en tu celular', 'Solo para cobrar'],
        answer: 1,
        why: 'La app guarda todo en la base del teléfono; solo entregas los archivos al administrador al cerrar la jornada.',
      },
    ],
    terms: ['jornada', 'ruta'],
  },
  {
    id: 'movil-vender',
    audience: 'movil',
    icon: 'cart',
    title: 'Vender en la ruta',
    minutes: 6,
    goal: 'Registrar una venta en una tienda desde el celular.',
    route: '/sales',
    video: 'movil-vender.mp4',
    lessons: [
      {
        title: 'Elige la tienda',
        body: 'Antes de vender eliges la tienda, entre las que tienes asignadas. Si la venta es de paso, toca «Vender sin cliente».',
      },
      {
        title: 'Agrega productos',
        body: 'La lista de productos aparece sin buscar. Toca un producto para agregarlo, y el contador muestra cuántos llevas. Para encontrar uno escribe su nombre o código. Los productos agotados aparecen bloqueados.',
        steps: [
          'Toca los productos que lleva la tienda.',
          'Pulsa “Ver carrito” para revisar cantidades.',
          'Confirma la venta.',
        ],
      },
      {
        title: 'Después de vender',
        body: 'El stock se descuenta al instante en tu celular. La venta queda en el Historial, y se envía al administrador cuando cierres la jornada.',
      },
    ],
    quiz: [
      {
        question: '¿Qué necesitas elegir antes de confirmar una venta en el celular?',
        options: ['El cliente por documento', 'La tienda asignada', 'El turno de caja'],
        answer: 1,
        why: 'Cada venta del celular se registra contra una de tus tiendas asignadas.',
      },
    ],
    terms: ['carrito', 'vuelto', 'stock'],
  },
  {
    id: 'movil-inventario',
    audience: 'movil',
    icon: 'box',
    title: 'El inventario en el celular',
    minutes: 4,
    goal: 'Entender de dónde sale tu stock y cómo actualizarlo.',
    route: '/inventory',
    video: 'movil-inventario.mp4',
    lessons: [
      {
        title: 'De dónde sale el stock',
        body: 'Tu stock es el que trae el último inventario que te dio el administrador, menos las ventas que has hecho y que él aún no ha incluido. Por eso baja solo cuando vendes.',
        tip: 'No tienes costos en el celular: solo ves el valor de venta.',
      },
      {
        title: 'Recibir un inventario nuevo',
        body: 'Cuando el administrador te entregue un archivo de inventario, ve a Jornada → “Recibir inventario” y elígelo. Si el archivo no es de inventario o está incompleto, la app te lo dice y no cambia nada.',
      },
      {
        title: 'Stock bajo',
        body: 'Un producto con 5 unidades o menos aparece como stock bajo; con 0 aparece agotado y no se puede vender.',
      },
    ],
    quiz: [
      {
        question: '¿Qué pasa con tu stock cuando haces una venta?',
        options: ['Nada hasta cerrar la jornada', 'Baja al instante', 'Se reinicia'],
        answer: 1,
        why: 'El stock del celular se calcula con el último inventario menos tus ventas pendientes.',
      },
    ],
    terms: ['stock', 'stock-minimo'],
  },
  {
    id: 'movil-visitas',
    audience: 'movil',
    icon: 'pin',
    title: 'Tiendas y visitas',
    minutes: 6,
    goal: 'Recorrer tu ruta y dejar constancia de cada visita.',
    route: '/worker-stores',
    video: 'movil-visitas.mp4',
    lessons: [
      {
        title: 'Mis tiendas y la ruta',
        body: 'En Mis tiendas ves las tiendas de tu ruta, cuántas has atendido hoy y cuáles están pendientes. “Hacer ruta” abre Google Maps por etapas, porque cada tramo admite 5 ubicaciones: abre las etapas en orden.',
      },
      {
        title: 'Crear una tienda',
        body: 'Si encuentras un cliente nuevo, créalo desde Visitas con “+ Crear tienda”: nombre, dirección, municipio y su ubicación en el mapa. Queda guardada en tu celular y aparece en tu ruta.',
      },
      {
        title: 'Registrar una visita',
        body: 'Si no hubo venta, deja constancia: local cerrado, sin venta (con el motivo), no encontrado o reagendar.',
        steps: ['Abre la pestaña Visitas.', 'Elige la tienda y la fecha.', 'Escoge el resultado y, si aplica, el motivo.', 'Guarda el informe.'],
        tip: 'Registrar el motivo de “sin venta” le sirve a tu administrador para entender la ruta.',
      },
    ],
    quiz: [
      {
        question: '¿Por qué la ruta se abre “por etapas” en Google Maps?',
        options: ['Para ahorrar batería', 'Porque cada tramo admite 5 ubicaciones', 'Porque no hay internet'],
        answer: 1,
        why: 'Google Maps móvil limita cada tramo a 5 ubicaciones; las etapas cubren toda la ruta.',
      },
    ],
    terms: ['ruta', 'visita'],
  },
  {
    id: 'movil-cierre',
    audience: 'movil',
    icon: 'send',
    title: 'Cerrar la jornada',
    minutes: 4,
    goal: 'Entregar tu día de trabajo al administrador sin perder nada.',
    route: '/worker-json',
    video: 'movil-cierre.mp4',
    lessons: [
      {
        title: 'Qué es cerrar la jornada',
        body: 'Al terminar el día, entrega al administrador tus ventas y visitas. La pestaña Jornada te dice cuántas ventas, cuánto dinero y cuántos informes tienes pendientes de enviar.',
        steps: [
          'Abre la pestaña Jornada.',
          'Revisa el resumen de lo pendiente.',
          'Pulsa “Cerrar jornada y guardar” y guarda el archivo.',
          'Envía el archivo a tu administrador.',
        ],
      },
      {
        title: 'Si no guardaste el archivo',
        body: 'Si cerraste el aviso sin guardar o necesitas el archivo otra vez, usa “Volver a guardar la última”. No pierdes nada.',
        tip: 'Envía el archivo apenas lo guardes. Si quedó atrás uno sin confirmar, aparece “Guardar todas las sin confirmar”.',
      },
    ],
    quiz: [
      {
        question: 'Cerraste la jornada pero no guardaste el archivo. ¿Qué haces?',
        options: ['Vuelves a vender todo', 'Usas “Volver a guardar la última”', 'Borras la app'],
        answer: 1,
        why: 'La app conserva el último cierre y te deja guardarlo otra vez.',
      },
    ],
    terms: ['jornada', 'visita'],
  },
  {
    id: 'movil-historial',
    audience: 'movil',
    icon: 'clock',
    title: 'Tu historial de ventas',
    minutes: 3,
    goal: 'Consultar tus ventas del día y de días anteriores.',
    route: '/sales-history',
    video: 'movil-historial.mp4',
    lessons: [
      {
        title: 'Hoy por defecto',
        body: 'El historial abre mostrando las ventas de hoy, con el total vendido arriba. Usa los botones Ayer, 7 días o Todo para ver más. Las ventas se agrupan por día con el subtotal de cada uno.',
      },
      {
        title: 'Filtros y detalle',
        body: 'El botón Filtros agrega estado, fechas, número de venta y método de pago; la cifra junto al botón te dice cuántos filtros tienes activos. Toca una venta para ver sus productos y pagos.',
      },
    ],
    quiz: [
      {
        question: '¿Qué ventas muestra el historial al abrirlo en el celular?',
        options: ['Todas', 'Las de hoy', 'Las de la semana'],
        answer: 1,
        why: 'Abre en “Hoy”; con el botón “Todo” ves el historial completo.',
      },
    ],
    terms: ['anulacion'],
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
