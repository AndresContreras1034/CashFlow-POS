import type { IconName } from './icons';
import { EXTRA_QUESTIONS } from './quizBank';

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
  icon: IconName;
  title: string;
  minutes: number;
  goal: string;
  /** Pantalla donde se practica. */
  route: string;
  /** Archivo opcional en public/capacitacion/videos/. Si no existe, no se muestra. */
  video?: string;
  lessons: Lesson[];
  quiz: QuizQuestion[];
  /** Ids del glosario relacionados. */
  terms: string[];
}


const BASE_MODULES: TrainingModule[] = [
  {
    id: 'movil-inicio',
    icon: 'phone',
    title: 'Tu celular de vendedor',
    minutes: 5,
    goal: 'Configurar tu celular, entrar con tu PIN y conocer las pestañas de la app.',
    route: '/workers',
    video: 'movil-inicio.mp4',
    lessons: [
      {
        title: 'Configura tu celular',
        body: 'La primera vez escribes tu nombre completo, igual que lo tiene tu administrador, y tocas «Conectar con Drive». Tu ID se asigna solo. Si el administrador te dio un archivo de configuración, también puedes usarlo con «Tengo un archivo de configuración».',
        steps: [
          'Escribe tu nombre completo.',
          'Si la app te lo pide, pega el código de conexión que te envió el administrador.',
          'Toca «Conectar con Drive».',
        ],
        tip: 'Si en la pestaña Hoy aparece «El PC no reconoce este celular», elige tu nombre en «Soy…» o escríbelo como está en el PC y toca «Usar este vendedor».',
      },
      {
        title: 'Tu PIN',
        body: 'Al entrar creas un PIN de cuatro números y lo repites para confirmarlo. Después la app lo pide cada vez que la abres y cuando vuelves tras más de 5 minutos fuera de ella. Con cinco errores seguidos tienes que esperar 30 segundos, y si sigues fallando la espera crece (hasta 15 minutos); se guarda aunque cierres la app.',
        tip: 'Elige cuatro números que solo tú sepas y no los compartas.',
      },
      {
        title: 'Olvidé mi PIN',
        body: 'En la pantalla del PIN hay dos salidas. Si tu celular está conectado con Drive, pídele al administrador que autorice el cambio y toca «Olvidé mi PIN: ya lo autorizó el administrador»; después creas un PIN nuevo. La otra es «Olvidé mi PIN: cargar mi configuración», que pide tu archivo de configuración de vendedor.',
        tip: 'El permiso del administrador es un archivo RestablecerPIN con la fecha de hoy (también vale el de ayer) y sirve una sola vez. Si dice que todavía no lo ha autorizado, avísale y vuelve a tocar el botón.',
      },
      {
        title: 'Las pestañas',
        body: 'Abajo tienes seis pestañas: Inicio con tu resumen y tus accesos, Vender, Inventario, Historial, Informes y Hoy, donde ves lo vendido, el estado de la sincronización y el respaldo. Puedes vender aunque no tengas internet, porque los datos viven en tu celular.',
      },
    ],
    quiz: [
      {
        question: '¿Necesitas internet para vender?',
        options: ['Sí, siempre', 'No, los datos están en tu celular', 'Solo para cobrar'],
        answer: 1,
        why: 'La app guarda todo en la base del teléfono. El internet solo se usa para sincronizar con el administrador, y eso pasa solo cuando hay señal.',
      },
    ],
    terms: ['sin-conexion', 'pin', 'conexion-drive'],
  },
  {
    id: 'movil-vender',
    icon: 'cart',
    title: 'Vender en la ruta',
    minutes: 7,
    goal: 'Elegir la tienda, registrar una venta y marcar tu llegada y tu salida.',
    route: '/sales',
    video: 'movil-vender.mp4',
    lessons: [
      {
        title: 'Elige la tienda',
        body: 'Al tocar Vender, la app pregunta «¿A qué lugar vas a hacer la venta?». Toca una de tus tiendas: toda venta lleva cliente. Con seis o más tiendas aparece un buscador y un filtro por municipio, y las que ya atendiste hoy salen marcadas como «Atendida».',
        tip: 'Para cambiar de tienda, toca «Cambiar» junto a «Vendiendo en».',
      },
      {
        title: 'Llegadas y salidas',
        body: 'Al escoger una tienda, la app anota tu hora de llegada. Arriba de la lista verás «Estás en… desde las…». Cuando termines en esa tienda toca «Ya salí»: se registra la hora de salida y cómo quedó la visita (venta realizada o sin venta). Se envía sola al administrador.',
        steps: [
          'Toca la tienda donde llegaste: queda marcada tu llegada.',
          'Vende, o registra la visita si no hubo venta.',
          'Vuelve a la lista de tiendas con «Cambiar» y toca «Ya salí».',
        ],
        tip: 'Si olvidas marcar la salida, pasadas 12 horas la app ya no toma esa hora como tuya.',
      },
      {
        title: 'Agrega productos',
        body: 'La lista de productos aparece sin buscar. Toca un producto para agregarlo y el contador rojo muestra cuántos llevas. Con una o dos letras se filtra la lista; con tres o más busca en todo, por nombre o código. Los productos sin existencias dicen «Agotado».',
        steps: [
          'Toca los productos que lleva la tienda.',
          'Pulsa «Ver carrito» para revisar cantidades; con − y + las cambias.',
          'Revisa el total y cobra.',
        ],
        tip: 'Si intentas vender más de lo que dice el sistema, la app te avisa y te pregunta antes de confirmar («Vender así»).',
      },
      {
        title: 'Cobra la venta',
        body: 'En el carrito eliges cómo se cobra: «Pagado» (lo normal), «Fiado» o «Al entregar». En Pagado, escoge efectivo, transferencia o tarjeta; si es efectivo, escribe lo recibido y la app calcula el vuelto. En Fiado escribe cuánto pagó ahora, si pagó algo. En Al entregar no recibes dinero todavía: lo anotas cuando lleves el pedido. Al final toca el botón de cobrar.',
      },
      {
        title: 'Después de vender',
        body: 'Verás «Venta #… registrada correctamente». La venta queda guardada en tu celular aunque no haya internet, el stock baja al instante y la venta aparece en el Historial. En cuanto hay conexión, la app la envía sola al administrador. Toca «Nueva venta» para seguir.',
      },
    ],
    quiz: [
      {
        question: '¿Qué necesitas elegir antes de confirmar una venta en el celular?',
        options: ['El cliente por documento', 'La tienda asignada', 'El turno de caja'],
        answer: 1,
        why: 'Cada venta del celular se registra en una de tus tiendas asignadas: no se puede vender sin cliente.',
      },
    ],
    terms: ['carrito', 'vuelto', 'stock', 'llegada-salida'],
  },
  {
    id: 'movil-inventario',
    icon: 'box',
    title: 'El inventario en el celular',
    minutes: 4,
    goal: 'Entender de dónde sale tu stock, cómo se actualiza y cómo consultarlo.',
    route: '/inventory',
    video: 'movil-inventario.mp4',
    lessons: [
      {
        title: 'De dónde sale el stock',
        body: 'Tu stock es el del último inventario que publicó el administrador, menos las ventas que has hecho y que él aún no ha descontado. Por eso baja solo cuando vendes, y cuando el administrador publica uno nuevo la app lo baja sola al sincronizar: no tienes que pedirlo.',
        tip: 'No tienes costos en el celular: solo ves el valor de venta.',
      },
      {
        title: 'Buscar y filtrar',
        body: 'En Inventario escribe parte del nombre para buscar un producto. El botón Filtros agrega categoría, estado del stock (normal, bajo o agotados) y orden por nombre. Toca un producto para ver sus variantes.',
      },
      {
        title: 'Stock bajo',
        body: 'Un producto con 5 unidades o menos aparece como stock bajo y arriba ves cuántos hay en ese caso. Con 0 aparece como agotado: en Vender dice «Agotado», y si intentas venderlo igual la app te avisa antes de confirmar.',
      },
      {
        title: 'Si no hay conexión con Drive',
        body: 'Si tu celular no está conectado, el administrador puede darte el inventario en un archivo. En la pestaña Hoy abre «Sin conexión con Drive», toca «Cargar inventario desde un archivo» y elígelo. Si el archivo no es de inventario o está incompleto, la app te lo dice y no cambia nada.',
      },
    ],
    quiz: [
      {
        question: '¿Qué pasa con tu stock cuando haces una venta?',
        options: ['Nada hasta que el administrador lo revise', 'Baja al instante', 'Se reinicia'],
        answer: 1,
        why: 'El stock del celular se calcula con el último inventario menos tus ventas pendientes.',
      },
    ],
    terms: ['stock', 'stock-minimo', 'variante', 'sincronizacion'],
  },
  {
    id: 'movil-visitas',
    icon: 'pin',
    title: 'Tiendas y visitas',
    minutes: 6,
    goal: 'Recorrer tu ruta, crear tiendas nuevas y dejar constancia de cada visita.',
    route: '/worker-stores',
    video: 'movil-visitas.mp4',
    lessons: [
      {
        title: 'Mis tiendas y la ruta',
        body: 'Desde Inicio, toca «Mis tiendas» para ver las tiendas de tu ruta y su ubicación; puedes buscar y filtrar por municipio. «Hacer ruta» abre Google Maps por etapas, porque cada tramo admite 5 ubicaciones: abre las etapas en orden.',
      },
      {
        title: 'Crear una tienda',
        body: 'Si encuentras un cliente nuevo, créalo en Informes › Visitas con «+ Crear tienda»: nombre, dirección, municipio y su ubicación, que marcas tocando el mapa. El municipio sale ya elegido (el último que usaste, o el de tu ruta) y lo cambias en la lista; si no está, toca «Otro…» y escríbelo. Al terminar toca «Crear y asignar a mi ruta». Queda guardada en tu celular y aparece en tu ruta.',
        tip: 'El mapa necesita internet; el resto de la app no.',
      },
      {
        title: 'Registrar una visita',
        body: 'Las ventas se hacen en Vender. En Informes › Visitas dejas constancia de cómo te fue: venta realizada, local cerrado, sin venta (con el motivo), no encontrado o reagendar la visita.',
        steps: [
          'Abre la pestaña Informes y toca Visitas.',
          'Elige la tienda asignada y la fecha de la visita.',
          'Escoge el resultado y, si aplica, el motivo.',
          'Escribe una observación si quieres y toca «Guardar informe».',
        ],
        tip: 'Registrar el motivo de «sin venta» le sirve a tu administrador para entender la ruta.',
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
    terms: ['ruta', 'visita', 'llegada-salida'],
  },
  {
    id: 'movil-informes',
    icon: 'chart',
    title: 'Informes: tu semana y devoluciones',
    minutes: 5,
    goal: 'Consultar tu día y tu semana, y avisar a la oficina de un producto que te devuelven.',
    route: '/worker-report',
    lessons: [
      {
        title: 'Las secciones de Informes',
        body: 'La pestaña Informes reúne cuatro secciones: Hoy, con tu avance de tiendas; Mi semana, con tus ventas y visitas de lunes a domingo; Devoluciones; y Visitas, donde registras cómo te fue en una tienda.',
        tip: 'Todo se calcula con lo que está guardado en tu celular. El pago y los sueldos no se ven aquí.',
      },
      {
        title: 'Mi semana',
        body: 'Muestra cada día de lunes a domingo con lo vendido, las ventas y las tiendas visitadas, y compara con la semana anterior. Con las flechas eliges otra semana. Si hoy sigue en curso o hay ventas que aún no se envían, la app te lo avisa; si la semana anterior no tuvo ventas, no inventa una comparación.',
      },
      {
        title: 'Informe de devolución',
        body: 'Cuando una tienda te devuelve producto, créalo desde Informes › Devoluciones. El informe solo avisa a la oficina: no descuenta ni repone el inventario de tu celular; allá deciden qué hacer.',
        steps: [
          'Abre Informes y toca Devoluciones.',
          'Toca «+ Nuevo informe de devolución» y elige la tienda y la fecha.',
          'Escoge el motivo: dañado, vencido, error de pedido, tienda cerrada u otro (con nota obligatoria).',
          'Busca cada producto y pon la cantidad, siempre un número entero.',
          'Toca «Guardar informe». Se envía solo con tu jornada.',
        ],
        tip: 'Mientras diga «Guardado en el celular» puedes editarlo o eliminarlo. Cuando diga «Enviado a la oficina» ya no se cambia.',
      },
    ],
    quiz: [
      {
        question: '¿Un informe de devolución cambia el inventario de tu celular?',
        options: ['Sí, lo repone', 'No, solo avisa a la oficina', 'Sí, lo descuenta'],
        answer: 1,
        why: 'El informe solo se registra: la oficina decide en el PC qué hacer con el producto.',
      },
    ],
    terms: ['jornada', 'sincronizacion'],
  },
  {
    id: 'movil-agenda',
    icon: 'chart',
    title: 'Agenda del día',
    minutes: 4,
    goal: 'Saber qué te toca hoy, qué quedó atrasado y qué viene mañana, según la agenda que te arma la oficina.',
    route: '/worker-report?s=agenda',
    lessons: [
      {
        title: 'Tu agenda por día',
        body: 'La oficina te arma una agenda de lunes a domingo: visitas a tiendas, pendientes escritos y entregas. Llega sola con la sincronización. En Informes › Agenda ves lo de hoy, ordenado como la oficina lo pensó; arriba eliges otro día para mirar la semana.',
        tip: 'Si dice «Tu oficina aún no te asignó agenda», no pasa nada: vender y visitar funciona igual.',
      },
      {
        title: 'Hoy, Atrasado y Mañana',
        body: 'Hoy muestra lo de este día: una visita queda como Hecha cuando ya vendiste en esa tienda o registraste la visita hoy. Atrasado junta lo que no se cumplió; una entrega sin marcar sigue saliendo hasta 30 días, también en Hoy como atrasada. Mañana es solo una vista previa. Un mismo cliente puede salir en varios días.',
        steps: [
          'Abre Informes y toca Agenda.',
          'Toca una visita para iniciar la venta de esa tienda con el flujo de siempre.',
          'En un pendiente de texto, tócalo para marcarlo hecho (solo se guarda en tu celular).',
        ],
        tip: 'Los pendientes de texto no cuentan como atrasados: son recordatorios.',
      },
    ],
    quiz: [
      {
        question: 'Una visita de la agenda queda «Hecha» cuando…',
        options: ['La oficina la marca', 'Vendiste o registraste la visita en esa tienda ese día', 'Pasa la medianoche'],
        answer: 1,
        why: 'La agenda usa lo que ya está guardado en tu celular: tus ventas y tus informes de visita.',
      },
    ],
    terms: ['ruta', 'visita'],
  },
  {
    id: 'movil-entregas',
    icon: 'send',
    title: 'Entregas',
    minutes: 4,
    goal: 'Si tu oficina te asigna entregas, anotar si se entregó o no y cuánto cobraste.',
    route: '/worker-report?s=agenda',
    lessons: [
      {
        title: 'Tu lista de entregas',
        body: 'Cuando eres entregador, tu agenda muestra cada entrega con la tienda, la referencia del pedido y el monto a cobrar. Desde esa vista no vendes ni cambias el inventario: solo anotas qué pasó con cada entrega.',
      },
      {
        title: 'Entregado o no entregado',
        body: 'Toca «Entregado» y escribe lo que te pagaron. Si dejas solo una parte, marca la entrega parcial e indica cuánto de cada producto. Si no se pudo, toca «No entregado» y elige el motivo; con «Otro motivo» la nota es obligatoria. Mientras no se haya enviado puedes tocar «Cambiar».',
        steps: [
          'Abre Informes › Agenda y busca la entrega.',
          'Toca «Entregado» o «No entregado».',
          'Escribe el monto cobrado o elige el motivo.',
          'Toca guardar. El resultado viaja solo con tu jornada.',
        ],
        tip: 'Cuando diga «Enviado a la oficina» el resultado ya no se cambia.',
      },
      {
        title: 'La tienda pide algo más',
        body: 'Si al entregar quieren otro producto, se lo das de una vez y se agrega a la misma factura: toca «Agregar a esta factura», añade el producto, escoge el motivo y guarda. Cobra según el valor nuevo que aparece como «Factura». El pedido para la próxima visita sí es una venta nueva.',
        tip: 'No registres lo extra como otra venta: podrían programarlo y entregarlo dos veces. «Venta adicional» solo aparece si la factura no se hizo en tu celular.',
      },
    ],
    quiz: [
      {
        question: '¿Una entrega marcada «No entregado» exige motivo?',
        options: ['No', 'Sí, siempre', 'Solo si cobraste algo'],
        answer: 1,
        why: 'Sin el motivo la oficina no sabe si reprogramar, recoger o cobrar de otra forma.',
      },
    ],
    terms: ['jornada', 'sincronizacion'],
  },
  {
    id: 'movil-cierre',
    icon: 'send',
    title: 'Cierre del día, envío y respaldo',
    minutes: 6,
    goal: 'Saber que tus ventas llegan solas al administrador, qué hacer sin internet y cómo respaldar tu celular.',
    route: '/worker-json',
    video: 'movil-cierre.mp4',
    lessons: [
      {
        title: 'Tu día se envía solo',
        body: 'La pestaña Hoy muestra cuánto has vendido y dice «Se envía solo»: cada venta y cada visita le llega al administrador sin que tengas que cerrar nada. Al terminar el día solo revisa que arriba diga «Sincronizado». Cada envío de tu jornada va firmado por tu celular, así el administrador sabe que es tuyo.',
        steps: [
          'Abre la pestaña Hoy.',
          'Revisa «Vendido hoy»: el total y cuántas ventas llevas.',
          'Mira el punto de sincronización: si dice «Sincronizado», todo llegó.',
        ],
        tip: 'Si aparece un aviso de jornadas sin confirmar, ábrelo: el PC todavía no las ha recibido.',
      },
      {
        title: 'Vincular tu celular con el código',
        body: 'La primera vez, el administrador te da un «código de vinculación» (empieza con CFP1.). Pégalo en la primera pantalla y toca «Vincular este celular»: el celular queda listo solo, con tu nombre y tu perfil, sin escribir correos ni elegir vendedor, y no hace falta que el computador del administrador esté encendido. Si ya tenías ventas guardadas, salen todas una sola vez. Tampoco tienes que comparar ninguna huella.',
        steps: [
          'Copia el código que te envió el administrador (por ejemplo, desde WhatsApp).',
          'Abre la app y toca «Pegar» (o mantén presionado el campo y elige Pegar).',
          'Toca «Vincular este celular» y espera: si el servicio estaba dormido puede tardar hasta 1 minuto.',
        ],
        tip: 'Si aparece un aviso rojo que dice «falta vincular», tus ventas están guardadas en el celular; pega tu código en ese mismo aviso y saldrán solas. Vender nunca se bloquea.',
      },
      {
        title: 'Avisos de sincronización',
        body: 'Arriba de cada pantalla aparece un aviso si algo impide enviar: el celular no está vinculado, el administrador lo desactivó (toca «Volver a vincular» y pega un código nuevo) o una jornada no se pudo entregar. En todos los casos tus ventas siguen guardadas y se envían solas cuando se arregla. En la pestaña «Hoy», sección Sincronización, ves el estado y puedes tocar «Sincronizar ahora».',
      },
      {
        title: 'Sincronización y sin internet',
        body: 'La app sincroniza cada minuto mientras está abierta, al volver la señal y al volver a la app. Sube tus ventas, visitas y ubicación, y baja el inventario y tus tiendas. Si no hay internet, sigue funcionando: lo pendiente espera en el celular y sale solo cuando regrese la conexión.',
        tip: 'Tu ubicación se comparte con el administrador, incluso con la app cerrada; verás un aviso fijo mientras pase.',
      },
      {
        title: 'Si el PC rechaza una jornada',
        body: 'Si el PC no acepta una jornada, en la tarjeta de sincronización aparece «El PC rechazó la jornada del…» con el motivo y qué hacer. Corrige lo que indica y toca «Reenviar».',
      },
      {
        title: 'Sin conexión con Drive',
        body: 'Si tu celular no está conectado, abre «Sin conexión con Drive» en la pestaña Hoy y toca «Compartir mis ventas por WhatsApp o correo»: la app prepara el archivo de tu jornada y te deja enviarlo por la app que elijas. Revisa que el archivo salga adjunto.',
      },
      {
        title: 'Respaldo y restauración',
        body: 'Las ventas que aún no se envían solo están en tu celular. Por eso la tarjeta «Respaldo del celular» te dice cuándo hiciste el último respaldo. Toca «Guardar respaldo» y súbelo a Drive o envíatelo por correo. Si el celular se pierde o se daña, en uno nuevo toca «Restaurar en un celular nuevo» y elige el archivo.',
        tip: 'La restauración solo funciona en un celular nuevo o reinstalado. Guarda un respaldo antes de desinstalar la app o cambiar de celular.',
      },
    ],
    quiz: [
      {
        question: 'Hiciste ventas sin internet. ¿Qué pasa con ellas?',
        options: ['Se pierden', 'Esperan en el celular y se envían solas cuando vuelve la conexión', 'Tienes que volver a hacerlas'],
        answer: 1,
        why: 'La app guarda todo en el celular y envía lo pendiente en cuanto hay conexión.',
      },
    ],
    terms: ['jornada', 'sincronizacion', 'respaldo', 'sin-conexion'],
  },
  {
    id: 'movil-historial',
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
        body: 'El botón Filtros agrega estado (completada, anulada o reembolsada), fechas, número de venta y método de pago. Toca una venta para ver sus productos y pagos, descargar la factura en PDF o usar «Editar venta», si está disponible.',
      },
    ],
    quiz: [
      {
        question: '¿Qué ventas muestra el historial al abrirlo en el celular?',
        options: ['Todas', 'Las de hoy', 'Las de la semana'],
        answer: 1,
        why: 'Abre en «Hoy»; con el botón «Todo» ves el historial completo.',
      },
    ],
    terms: ['carrito', 'vuelto'],
  },
];

/** Los módulos con su evaluación completa (las preguntas base más las del banco). */
export const TRAINING_MODULES: TrainingModule[] = BASE_MODULES.map(module => ({
  ...module,
  quiz: [...module.quiz, ...(EXTRA_QUESTIONS[module.id] ?? [])],
}));

export function getModule(id: string): TrainingModule | undefined {
  return TRAINING_MODULES.find(module => module.id === id);
}
