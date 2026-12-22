import { getModule } from './content';

/**
 * Retos de situaciones reales: se cuenta un caso de la tienda o de la ruta y la persona decide qué haría.
 * Cada opción explica sus consecuencias, así que equivocarse enseña. Cada reto tiene exactamente una opción «best».
 */
export type Verdict = 'best' | 'ok' | 'bad';

export interface ChallengeOption {
  text: string;
  verdict: Verdict;
  feedback: string;
}

export interface Challenge {
  id: string;
  moduleId: string;
  title: string;
  situation: string;
  options: ChallengeOption[];
}

const best = (text: string, feedback: string): ChallengeOption => ({ text, verdict: 'best', feedback });
const ok = (text: string, feedback: string): ChallengeOption => ({ text, verdict: 'ok', feedback });
const bad = (text: string, feedback: string): ChallengeOption => ({ text, verdict: 'bad', feedback });

const ALL_SCENARIOS: Challenge[] = [
  /* ============================================================== ESCRITORIO */
  {
    id: 'rt-pc-copia',
    moduleId: 'pc-inicio',
    title: 'El disco se puede dañar',
    situation: 'El dueño pregunta si el negocio está protegido si el computador falla. Tienes la copia automática activada, pero se guarda solo en el mismo equipo.',
    options: [
      best('Copiar también el archivo de la copia a una USB o a la nube', 'Eso es proteger de verdad: si el disco se daña, la copia sigue viva en otro lugar.'),
      ok('Decirle que sí, que la copia automática es suficiente', 'Ayuda con un error de uso, pero no con un daño del disco: se perdería junto con todo lo demás.'),
      bad('Apagar la copia para que no ocupe espacio', 'Sin copia, un daño del computador significa empezar de cero.'),
    ],
  },
  {
    id: 'rt-pc-licencia',
    moduleId: 'pc-inicio',
    title: 'Computador nuevo, licencia vieja',
    situation: 'Compraron un computador nuevo y copiaste el archivo de licencia del anterior. El programa no se activa.',
    options: [
      best('Enviar el ID de instalación del equipo nuevo a quien emite la licencia y pedir una para ese equipo', 'La licencia se firma para el ID de instalación de cada equipo, por eso la de otro computador no sirve.'),
      ok('Reinstalar el programa varias veces a ver si la acepta', 'Reinstalar no cambia el ID del equipo: la licencia seguirá sin coincidir.'),
      bad('Seguir usando el computador viejo para siempre', 'Funciona, pero evitas el problema en lugar de resolverlo: lo correcto es licenciar el equipo nuevo.'),
    ],
  },
  {
    id: 'rt-pc-variantes',
    moduleId: 'pc-inventario',
    title: 'La camiseta de tres tallas',
    situation: 'Llegó una camiseta en azul y roja, tallas M y L. Tienes que dejarla lista para vender y contar bien su stock.',
    options: [
      best('Un producto «Camiseta» con una variante por cada color y talla', 'Cada variante lleva su propio precio, stock y código de barras: así el conteo es exacto.'),
      ok('Un producto distinto por cada combinación', 'Funciona, pero llena el catálogo de productos repetidos y es más difícil de ordenar.'),
      bad('Un solo producto con una variante y escribir las tallas en el nombre', 'No sabrías cuánto stock hay de cada talla: todo se cuenta junto.'),
    ],
  },
  {
    id: 'rt-pc-inactivo',
    moduleId: 'pc-inventario',
    title: 'Un producto que ya no se vende',
    situation: 'Dejaste de vender unas gomitas, pero quieres seguir viendo en los reportes lo que vendiste de ellas.',
    options: [
      best('Dejar el producto inactivo', 'Un producto inactivo no se vende, pero conserva su historial.'),
      ok('Ponerle stock cero con un ajuste', 'Evita que se venda, pero sigue ensuciando la lista y aparece como agotado.'),
      bad('Borrarlo', 'Borrarlo te hace perder el historial que querías conservar.'),
    ],
  },
  {
    id: 'rt-pc-excel',
    moduleId: 'pc-inventario',
    title: 'Ochocientos productos en Excel',
    situation: 'Tienes tu lista de productos en Excel y necesitas cargarla al programa cuanto antes.',
    options: [
      best('Importar primero unos pocos productos de prueba y, si salen bien, cargar el resto', 'Así confirmas que las columnas están bien antes de mover cientos de filas.'),
      ok('Importar los ochocientos de una vez', 'Puede salir bien, pero si una columna está mal tendrás que corregir cientos de productos.'),
      bad('Digitarlos uno por uno', 'Te tomaría horas y se pueden colar errores de digitación: para eso existe la plantilla.'),
    ],
  },
  {
    id: 'rt-pc-entrada',
    moduleId: 'pc-stock',
    title: 'Llegó el pedido',
    situation: 'El proveedor entregó 50 cajas de un producto. Todavía no las has acomodado.',
    options: [
      best('Registrar una entrada con el motivo', 'La entrada suma las unidades y deja en el kardex que fue una recepción de mercancía.'),
      ok('Hacer un ajuste al nuevo total', 'El stock queda bien, pero el kardex dice «corrección» en vez de «recepción».'),
      bad('Esperar y registrarlo cuando se empiece a vender', 'Vendes sin stock en el sistema y el historial queda confuso.'),
    ],
  },
  {
    id: 'rt-pc-conteo',
    moduleId: 'pc-stock',
    title: 'Contar el inventario sin dejar de vender',
    situation: 'Vas a hacer la toma de inventario un sábado de mucho movimiento.',
    options: [
      best('Contar sin mirar el stock del sistema y evitar vender esos productos mientras tanto', 'Un conteo honesto y sin ventas en medio da diferencias reales.'),
      ok('Contar por categoría, aunque se siga vendiendo', 'Reduce el problema, pero cada venta durante el conteo crea diferencias falsas.'),
      bad('Aplicar el conteo y deshacerlo si algo sale mal', 'Aplicar el conteo no se puede deshacer: revisa las diferencias antes de aplicar.'),
    ],
  },
  {
    id: 'rt-pc-pago-mixto',
    moduleId: 'pc-ventas',
    title: 'Mitad efectivo, mitad tarjeta',
    situation: 'El total es $60.000. El cliente paga $20.000 en efectivo y el resto con tarjeta.',
    options: [
      best('Dividir el pago: $20.000 en efectivo y $40.000 en tarjeta, y confirmar cuando sumen el total', 'La venta se confirma cuando los pagos cubren exactamente el total.'),
      ok('Hacer dos ventas separadas', 'Funciona, pero el cliente queda con dos tickets y el historial con dos ventas.'),
      bad('Cobrar todo en efectivo y arreglar la tarjeta después', 'El turno esperaría efectivo que nunca entró y el arqueo no cuadraría.'),
    ],
  },
  {
    id: 'rt-pc-espera',
    moduleId: 'pc-ventas',
    title: 'Llegó otro cliente con prisa',
    situation: 'Estás armando el carrito de un cliente cuando llega otro que solo lleva un producto.',
    options: [
      best('Guardar el primer carrito en espera, atender al segundo y retomar el primero', 'Las ventas en espera existen para esto (máximo 5 por terminal).'),
      ok('Vaciar el carrito y armarlo de nuevo después', 'Pierdes el trabajo hecho y puedes olvidar algún producto.'),
      bad('Cerrar el programa para que no se pierda', 'Una venta en espera no está registrada: al cerrar el programa puede perderse.'),
    ],
  },
  {
    id: 'rt-pc-cortesia',
    moduleId: 'pc-ventas',
    title: 'Una muestra de regalo',
    situation: 'Quieres regalarle un producto a un cliente frecuente.',
    options: [
      best('Registrar una venta de cortesía y escribir el motivo', 'El total queda en $0, descuenta stock y se marca como cortesía en el historial.'),
      ok('Sacar el producto con una salida de stock', 'El stock baja, pero no queda como venta ni aparece en el historial de ventas.'),
      bad('Dárselo sin registrar nada', 'El stock del sistema ya no coincidirá con el real y no sabrás qué pasó.'),
    ],
  },
  {
    id: 'rt-pc-anular',
    moduleId: 'pc-historial',
    title: 'Se cobró un producto equivocado',
    situation: 'Te das cuenta de que una venta quedó con otro producto. El cliente pagó en efectivo y ya se fue.',
    options: [
      best('Buscarla en el historial, confirmar el número y el total, anularla con motivo y registrar la correcta', 'Anular repone el stock y saca el efectivo del turno actual; el motivo queda para auditoría.'),
      ok('Corregirlo con una salida y una entrada de stock', 'El stock se acomoda, pero la venta sigue mal en el historial y en los reportes.'),
      bad('Dejarla así y avisar al cliente la próxima vez', 'El reporte y el arqueo quedan con un error que nadie podrá explicar.'),
    ],
  },
  {
    id: 'rt-pc-copia-ticket',
    moduleId: 'pc-historial',
    title: 'El cliente perdió su ticket',
    situation: 'Un cliente pide otra copia del ticket de una compra de la semana pasada.',
    options: [
      best('Buscar la venta en el historial y reimprimir el ticket', 'La reimpresión sale marcada como COPIA para que no se confunda con el original.'),
      ok('Hacer una anulación y volver a vender', 'Consigues un ticket, pero moviste stock y caja sin necesidad.'),
      bad('Hacer una venta nueva igual', 'Duplicas la venta: stock y reportes quedan inflados.'),
    ],
  },
  {
    id: 'rt-pc-arqueo',
    moduleId: 'pc-caja',
    title: 'Faltan $5.000 al cerrar',
    situation: 'Al cerrar el turno, el sistema espera $230.000 y tú cuentas $225.000.',
    options: [
      best('Contar otra vez y, si sigue igual, escribir lo que realmente hay: $225.000', 'El arqueo sirve para ver diferencias reales. El Informe Z registrará la diferencia.'),
      ok('Escribir $225.000 sin volver a contar', 'Es honesto, pero un recuento rápido puede ahorrarte una diferencia por un billete mal contado.'),
      bad('Escribir $230.000 para que cuadre', 'Escondes el faltante y nunca sabrás de dónde vino.'),
    ],
  },
  {
    id: 'rt-pc-domicilio',
    moduleId: 'pc-caja',
    title: 'Pagar un domicilio con dinero de la caja',
    situation: 'Sacas $8.000 de la caja para pagarle a un domiciliario.',
    options: [
      best('Registrar un movimiento manual de salida con una nota', 'Todo dinero que sale sin ser una venta se registra, y la nota explica el motivo.'),
      ok('Anotarlo en un papel y registrarlo al cierre', 'Puede funcionar, pero si el papel se pierde el arqueo no cuadrará.'),
      bad('No registrarlo', 'Al cerrar faltarán $8.000 sin explicación.'),
    ],
  },
  {
    id: 'rt-pc-deudas',
    moduleId: 'pc-clientes',
    title: 'Lunes por la mañana',
    situation: 'Empieza la semana y quieres saber a quién le debes pagar primero.',
    options: [
      best('Tocar la tarjeta «Vencido» para filtrar la lista', 'Lo vencido es lo más urgente: con un clic ves solo eso.'),
      ok('Tocar «Próximo a vencer»', 'Es útil para planear, pero primero conviene lo que ya venció.'),
      bad('Revisar la lista completa en orden alfabético', 'Pierdes tiempo y puedes pasar por alto una deuda vencida.'),
    ],
  },
  {
    id: 'rt-pc-cliente-inactivo',
    moduleId: 'pc-clientes',
    title: 'Un cliente que ya no compra',
    situation: 'No quieres seguir asignando a un cliente en ventas nuevas, pero sí conservar sus compras anteriores.',
    options: [
      best('Dejarlo inactivo', 'Un cliente inactivo no se asigna a ventas nuevas y conserva sus compras.'),
      ok('Cambiarle el nombre a «NO USAR»', 'Funciona, pero ensucia el directorio y sigue pudiendo asignarse.'),
      bad('Borrarlo', 'Perderías la relación con sus compras anteriores.'),
    ],
  },
  {
    id: 'rt-pc-llamar',
    moduleId: 'pc-proveedores',
    title: 'Hoy toca reponer',
    situation: 'Tienes un rato libre y quieres llamar a los proveedores por lo que se está acabando.',
    options: [
      best('Abrir el panel «Para llamar» y contactar desde cada tarjeta', 'Reúne a los proveedores con productos por reponer y trae el pedido ya armado.'),
      ok('Revisar producto por producto el stock bajo', 'Llegas al mismo resultado, pero perdiendo mucho más tiempo.'),
      bad('Esperar a que se agoten para llamar', 'Un producto agotado es una venta perdida.'),
    ],
  },
  {
    id: 'rt-pc-sin-proveedor',
    moduleId: 'pc-proveedores',
    title: 'No aparece en «Para llamar»',
    situation: 'Un producto tiene poco stock, pero su proveedor no aparece en el panel «Para llamar».',
    options: [
      best('Vincular el producto a su proveedor desde su ficha', 'Los productos «Sin proveedor» no entran a la reposición hasta que los vinculas.'),
      ok('Llamar a todos los proveedores a ver cuál lo tiene', 'Es lento y vas a repetirlo la próxima vez.'),
      bad('Subir el stock mínimo del producto', 'Eso no lo vincula con nadie: seguirá sin aparecer.'),
    ],
  },
  {
    id: 'rt-pc-auditoria',
    moduleId: 'pc-reportes',
    title: '¿Quién anuló esa venta?',
    situation: 'El dueño pregunta quién anuló una venta ayer y por qué.',
    options: [
      best('Abrir Auditoría y filtrar por módulo y fecha', 'La auditoría dice quién, cuándo y qué cambió, y nadie puede editarla.'),
      ok('Mirar la pestaña Resumen de Reportes', 'Verás cuánto se vendió, pero no quién hizo cada cosa.'),
      bad('Preguntarle a cada empleado de memoria', 'Es lento y poco confiable: la auditoría existe para no depender de memoria.'),
    ],
  },
  {
    id: 'rt-pc-ganancia',
    moduleId: 'pc-reportes',
    title: '¿Qué producto deja más ganancia?',
    situation: 'Quieres saber qué producto te deja más plata de verdad, no solo cuál se vende más.',
    options: [
      best('Pestaña Productos, ordenada por ganancia', 'La ganancia descuenta el costo, por eso la lista cambia respecto a ingresos y unidades.'),
      ok('Pestaña Productos, ordenada por ingresos', 'Muestra lo que entró, pero un producto con costo alto puede dejar poco.'),
      bad('Pestaña Productos, ordenada por unidades', 'El que más se vende puede ser el que menos deja.'),
    ],
  },
  {
    id: 'rt-pc-id',
    moduleId: 'pc-trabajadores',
    title: 'La jornada de Carlos no se reconoce',
    situation: 'Carlos escribió «CARLOS-01» como su ID en el celular, pero tú creaste su perfil como «carlos01».',
    options: [
      best('Corregir el perfil para que su ID coincida exactamente con el del celular', 'El ID es lo que relaciona sus archivos con su perfil: debe ser idéntico.'),
      ok('Crear un perfil nuevo con «CARLOS-01»', 'Funciona, pero dejas un perfil duplicado y el historial separado.'),
      bad('Pedirle que cambie su nombre en el celular', 'El nombre no es lo que importa: el que debe coincidir es el ID.'),
    ],
  },
  {
    id: 'rt-pc-reasignar',
    moduleId: 'pc-trabajadores',
    title: 'Una tienda cambia de vendedor',
    situation: 'La tienda «Doña Rosa» la visitaba Luis, pero desde esta semana la visita Ana.',
    options: [
      best('Abrir el perfil de Ana y marcar la tienda', 'Si la tienda ya era de otro vendedor, al marcarla se reasigna.'),
      ok('Quitársela primero a Luis y luego dársela a Ana', 'Funciona, pero es un paso de más.'),
      bad('Crear una tienda nueva con el mismo nombre', 'Quedaría duplicada y se separaría su historial.'),
    ],
  },

  /* ================================================================== CELULAR */
  {
    id: 'rt-mv-sin-senal',
    moduleId: 'movil-inicio',
    title: 'Sin señal en la ruta',
    situation: 'Llegas a una zona sin señal y una tienda quiere comprarte.',
    options: [
      best('Vender normal: los datos viven en tu celular', 'La app funciona sin internet. Solo entregas los archivos al cerrar la jornada.'),
      ok('Anotar la venta en un cuaderno y pasarla después', 'Doble trabajo y riesgo de olvidar algo: no hace falta.'),
      bad('No vender hasta tener señal', 'Pierdes la venta sin ninguna razón: la app no necesita internet.'),
    ],
  },
  {
    id: 'rt-mv-registro',
    moduleId: 'movil-inicio',
    title: 'Tu primer registro',
    situation: 'Abres la app por primera vez y te pide tu nombre.',
    options: [
      best('Escribir tu nombre completo, igual que lo tiene tu administrador', 'Con eso se reconocen tus ventas, informes y tiendas.'),
      ok('Escribir solo tu nombre de pila', 'Puede no coincidir con tu perfil y tus archivos no se reconocerían.'),
      bad('Escribir un apodo', 'Tu administrador no encontrará tu perfil.'),
    ],
  },
  {
    id: 'rt-mv-tienda-nueva',
    moduleId: 'movil-vender',
    title: 'Una tienda que no está en tu ruta',
    situation: 'Un cliente nuevo quiere comprarte y no aparece entre tus tiendas. Quieres que quede en tu ruta.',
    options: [
      best('Crear la tienda desde Visitas con «+ Crear tienda» y luego venderle', 'Queda guardada en tu celular y aparece en tu ruta.'),
      ok('Tocar «Vender sin cliente»', 'La venta se registra, pero la tienda no queda en tu ruta.'),
      bad('Venderle como si fuera otra tienda de tu lista', 'La venta quedaría en el cliente equivocado y tu administrador vería datos falsos.'),
    ],
  },
  {
    id: 'rt-mv-agotado',
    moduleId: 'movil-vender',
    title: 'Producto bloqueado',
    situation: 'La tienda pide Chocolatina, pero en tu pantalla aparece agotada y no puedes tocarla. Ayer el administrador te dio un inventario nuevo.',
    options: [
      best('Revisar si ya cargaste el archivo en Jornada → «Recibir inventario»', 'Tu stock sale del último inventario cargado: si no lo cargaste, sigues con el viejo.'),
      ok('Venderle otros productos y avisar al administrador', 'Es un plan B razonable, pero primero descarta que solo faltaba cargar el inventario.'),
      bad('Esperar a cerrar la jornada para ver si aparece', 'Cerrar la jornada no cambia tu inventario y pierdes la venta.'),
    ],
  },
  {
    id: 'rt-mv-stock-bajo',
    moduleId: 'movil-inventario',
    title: 'Cuatro unidades',
    situation: 'Ves las gomitas con 4 unidades en el inventario.',
    options: [
      best('Es stock bajo: todavía se puede vender, pero conviene avisar que falta reponer', 'Con 5 unidades o menos se muestra como bajo; con 0 se bloquea.'),
      ok('Está agotado y no se puede vender', 'No: agotado es 0. Con 4 aún puedes vender.'),
      bad('Es un error de la app', 'Es una alerta normal de stock bajo.'),
    ],
  },
  {
    id: 'rt-mv-archivo-malo',
    moduleId: 'movil-inventario',
    title: 'Un archivo que no es de inventario',
    situation: 'Intentas recibir el inventario, pero la app dice que el archivo no es de inventario.',
    options: [
      best('Pedirle a tu administrador el archivo de inventario correcto', 'La app no cambió nada: tu inventario anterior sigue intacto.'),
      ok('Intentar el mismo archivo varias veces', 'El resultado será el mismo: el archivo no es el correcto.'),
      bad('Reinstalar la app', 'Podrías perder lo que aún no has enviado. No hace falta.'),
    ],
  },
  {
    id: 'rt-mv-cerrado',
    moduleId: 'movil-visitas',
    title: 'Local cerrado',
    situation: 'Llegas a una tienda de tu ruta y está cerrada.',
    options: [
      best('Registrar la visita con el resultado «Local cerrado»', 'Queda constancia para el administrador de que fuiste.'),
      ok('Avisarle por mensaje y no registrar nada', 'El mensaje se pierde: el informe de visita es lo que viaja con tu jornada.'),
      bad('Seguir a la siguiente tienda sin dejar nada', 'Para tu administrador, esa tienda no fue visitada.'),
    ],
  },
  {
    id: 'rt-mv-sin-venta',
    moduleId: 'movil-visitas',
    title: 'No te compraron',
    situation: 'La dueña de una tienda dice que todavía tiene mucha mercancía y hoy no te compra.',
    options: [
      best('Registrar «Sin venta» y escoger el motivo', 'El motivo ayuda a tu administrador a entender cómo va la ruta.'),
      ok('Marcar «Reagendar»', 'Está bien si acordaron volver, pero aquí lo que pasó fue que no hubo venta.'),
      bad('No registrar la visita porque no hubo venta', 'Perdemos el rastro de la visita y de su razón.'),
    ],
  },
  {
    id: 'rt-mv-etapas',
    moduleId: 'movil-visitas',
    title: 'Doce tiendas, cinco paradas',
    situation: 'Tu ruta tiene doce tiendas y Google Maps solo te muestra cinco.',
    options: [
      best('Abrir las etapas de la ruta en orden, una tras otra', 'Cada tramo de Google Maps admite 5 ubicaciones: las etapas cubren toda la ruta.'),
      ok('Armar la ruta a mano en Google Maps', 'Funciona, pero pierdes lo que la app ya organizó por ti.'),
      bad('Visitar solo las primeras cinco', 'Las demás tiendas se quedarían sin visita.'),
    ],
  },
  {
    id: 'rt-mv-apagado',
    moduleId: 'movil-cierre',
    title: 'El celular se apagó',
    situation: 'Cerraste la jornada, pero el celular se apagó antes de que guardaras y enviaras el archivo.',
    options: [
      best('Usar «Volver a guardar la última» y enviar el archivo', 'La app conserva el último cierre: no se pierde nada.'),
      ok('Rehacer todas las ventas del día', 'No hace falta: las ventas siguen guardadas.'),
      bad('Borrar los datos de la app para empezar limpio', 'Perderías lo que aún no has entregado.'),
    ],
  },
  {
    id: 'rt-mv-ultima-venta',
    moduleId: 'movil-cierre',
    title: 'Una llamada antes de cerrar',
    situation: 'Estás por cerrar la jornada y una tienda te llama para pedir mercancía.',
    options: [
      best('Venderle primero y cerrar la jornada al final', 'Se cierra cuando ya no vas a vender más: así todo viaja en un solo archivo.'),
      ok('Cerrar ahora y registrar esa venta en la jornada de mañana', 'Mezclas días: el administrador verá la venta en una fecha que no es.'),
      bad('Decirle que no puedes porque ya vas a cerrar', 'Pierdes una venta que sí podías hacer.'),
    ],
  },
  {
    id: 'rt-mv-ayer',
    moduleId: 'movil-historial',
    title: 'Un cliente discute su compra de ayer',
    situation: 'Una tienda dice que ayer le cobraste de más.',
    options: [
      best('Ir al Historial, tocar «Ayer» y abrir la venta para ver productos y pagos', 'El detalle muestra exactamente qué se llevó y cómo pagó.'),
      ok('Tocar «Todo» y buscar entre todas las ventas', 'Llegas, pero con muchas más ventas que revisar.'),
      bad('Responderle de memoria', 'El historial existe para no discutir de memoria.'),
    ],
  },
  {
    id: 'rt-mv-semana',
    moduleId: 'movil-historial',
    title: '¿Cuánto vendí esta semana?',
    situation: 'Quieres saber cuánto llevas vendido en los últimos siete días.',
    options: [
      best('Tocar «7 días» y mirar el total vendido', 'El total suma las ventas completadas del periodo.'),
      ok('Sumar a mano día por día', 'Llegas al mismo número, pero tomando mucho más tiempo.'),
      bad('Mirar solo «Hoy»', 'Solo verías lo de hoy.'),
    ],
  },
];

/** Solo los retos de módulos que existen en esta versión del programa. */
export const SCENARIOS: Challenge[] = ALL_SCENARIOS.filter(scenario => getModule(scenario.moduleId));

export const scenariosFor = (moduleId: string): Challenge[] =>
  SCENARIOS.filter(scenario => scenario.moduleId === moduleId);

/** Una pregunta de la evaluación convertida en reto, para el repaso de errores. */
export function quizChallenge(moduleId: string, index: number): Challenge | undefined {
  const module = getModule(moduleId);
  const question = module?.quiz[index];
  if (!module || !question) return undefined;
  return {
    id: `q:${moduleId}#${index}`,
    moduleId,
    title: module.title,
    situation: question.question,
    options: question.options.map((text, position) =>
      position === question.answer
        ? best(text, question.why)
        : bad(text, `No es esta. ${question.why}`)),
  };
}

export function challengeById(id: string): Challenge | undefined {
  if (id.startsWith('q:')) {
    const [moduleId, index] = id.slice(2).split('#');
    return quizChallenge(moduleId, Number(index));
  }
  return SCENARIOS.find(scenario => scenario.id === id);
}
