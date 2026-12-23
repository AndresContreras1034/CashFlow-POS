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
      bad('Esperar y registrarlo otro día', 'Los celulares siguen vendiendo con un stock que no existe y el historial queda confuso.'),
    ],
  },
  {
    id: 'rt-pc-anular',
    moduleId: 'pc-historial',
    title: 'Se cobró un producto equivocado',
    situation: 'Te das cuenta de que una venta quedó con otro producto. El cliente pagó en efectivo y ya se fue.',
    options: [
      best('Buscarla en el historial, confirmar el número y el total, anularla con motivo', 'Anular repone el stock y el motivo queda para auditoría.'),
      ok('Corregirlo con una salida y una entrada de stock', 'El stock se acomoda, pero la venta sigue mal en el historial y en los reportes.'),
      bad('Dejarla así y avisar al cliente la próxima vez', 'El reporte queda con un error que nadie podrá explicar.'),
    ],
  },
  {
    id: 'rt-pc-copia-ticket',
    moduleId: 'pc-historial',
    title: 'El cliente perdió su ticket',
    situation: 'Un cliente de ruta pide otra copia del ticket de una compra de la semana pasada.',
    options: [
      best('Buscar la venta en el historial y reimprimir el ticket', 'La reimpresión sale marcada como COPIA para que no se confunda con el original.'),
      ok('Hacer una anulación y volver a vender', 'Consigues un ticket, pero moviste el stock sin necesidad.'),
      bad('Hacer una venta nueva igual', 'Duplicas la venta: stock y reportes quedan inflados.'),
    ],
  },
  {
    id: 'rt-pc-devolucion-vencido',
    moduleId: 'pc-devoluciones',
    title: 'La tienda devuelve dulces vencidos',
    situation: 'Una tienda de tu ruta te regresa 2 bolsas vencidas de una venta de la semana pasada.',
    options: [
      best('Registrar una devolución de esa venta con destino «Merma»', 'La devolución queda ligada a la venta y el stock no sube con producto que no se puede vender.'),
      ok('Registrarla con destino «Vuelve al stock»', 'Queda registrada, pero el inventario mostraría producto vencido como disponible.'),
      bad('Anular toda la venta', 'Anulas productos que el cliente sí se quedó y el stock se repone completo.'),
    ],
  },
  {
    id: 'rt-pc-deudas',
    moduleId: 'pc-clientes',
    title: 'Lunes por la mañana',
    situation: 'Empieza la semana y quieres saber a quién le debes pagar primero (Cuentas → pestaña «Por pagar · Deudas»).',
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
      best('En Tiendas y rutas, abrir la tienda y elegir a Ana como vendedor encargado', 'Si la tienda ya era de otro vendedor, al elegir el nuevo se reasigna.'),
      ok('Quitársela primero a Luis y luego dársela a Ana', 'Funciona, pero es un paso de más.'),
      bad('Crear una tienda nueva con el mismo nombre', 'Quedaría duplicada y se separaría su historial.'),
    ],
  },
  {
    id: 'rt-pc-entrega-ruta',
    moduleId: 'pc-entregas',
    title: 'El entregador del martes se enferma',
    situation: 'Luis lleva la ruta «Norte» de los martes, pero esta semana no puede trabajar y Beto sí.',
    options: [
      best('En Rutas por día, cambiar el entregador de la ruta «Norte» a Beto', 'Reasignar el entregador de la ruta conserva sus tiendas y su orden, y el cambio queda en la auditoría.'),
      ok('Crear una ruta nueva con las mismas tiendas para Beto', 'Funciona, pero duplicas la ruta y tendrías que volver a ordenar las tiendas.'),
      bad('Borrar la ruta y empezar de cero', 'Pierdes el orden de las tiendas; además, con ventas asignadas el sistema no la deja borrar.'),
    ],
  },
  {
    id: 'rt-pc-ajuste-conteo',
    moduleId: 'pc-stock',
    title: 'El conteo no coincide',
    situation: 'Contaste una variante y hay 8 unidades, pero el sistema dice 11. ¿Cómo lo corriges?',
    options: [
      best('Hacer un ajuste en esa variante a 8 unidades, con el motivo', 'El ajuste deja el stock en el valor real y queda en el kardex con su motivo.'),
      ok('Registrar una salida de 3 unidades', 'El stock queda bien, pero el kardex dice «salida» en vez de «corrección».'),
      bad('Dejarlo así hasta que alguien note la diferencia', 'La diferencia seguirá y los pedidos se calcularán con un stock falso.'),
    ],
  },
  {
    id: 'rt-pc-faltantes',
    moduleId: 'pc-stock',
    title: 'Llegaron ventas sin existencias',
    situation: 'Después de importar la jornada de Luis, un producto quedó en −12. Quieres reponerlo.',
    options: [
      best('Abrir Inventario → Faltantes, marcar el producto y pulsar «Registrar pedido»; subir el stock cuando llegue la mercancía', 'Faltantes muestra lo que se debe y lo ya pedido; el stock sube al recibir, no al pedir.'),
      ok('Hacer un ajuste a cero para que no se vea negativo', 'Tapas el problema: se debían 12 unidades a las tiendas y el sistema ya no lo muestra.'),
      bad('Descartar las ventas de esa jornada', 'Las ventas fueron reales: descartarlas falsea los reportes y no resuelve la falta.'),
    ],
  },
  {
    id: 'rt-pc-drive-clave',
    moduleId: 'pc-drive',
    title: 'Conectar el computador con Drive',
    situation: 'Tienes la dirección del script y su clave. Quieres comprobar que funcionan antes de dejarlas guardadas.',
    options: [
      best('Escribir ambas, pulsar «Probar conexión» y, si sale bien, «Guardar»', 'La prueba confirma la conexión sin cambiar nada; la clave queda en el Administrador de credenciales.'),
      ok('Pulsar «Guardar» directamente', 'Funciona, pero si algo está mal lo descubrirás después, sin saber cuál dato falló.'),
      bad('Pegar la clave en un archivo de texto del escritorio', 'La clave no debe quedar a la vista: el programa ya la guarda de forma segura.'),
    ],
  },
  {
    id: 'rt-pc-aceptar-celular',
    moduleId: 'pc-drive',
    title: 'Un celular con otra clave',
    situation: 'Ana reinstaló la app del celular y su jornada llega con el aviso «Aceptar este celular».',
    options: [
      best('Confirmar con Ana que reinstaló y entonces aceptar', 'Aceptar reemplaza la clave anterior: hazlo solo si sabes que es su celular.'),
      ok('Aceptarlo sin preguntar', 'Probablemente sea correcto, pero no verificas que nadie más use la clave.'),
      bad('Desactivar «Exigir firma» para que pase', 'Quitas la protección para todos los celulares por un solo caso.'),
    ],
  },
  {
    id: 'rt-pc-por-resolver',
    moduleId: 'pc-drive',
    title: 'Una venta no se guardó',
    situation: 'Al agregar la jornada de Luis, una venta quedó en «Ventas por resolver» porque un producto no existía en el inventario.',
    options: [
      best('Crear o corregir el producto y pulsar «Reintentar» en esa venta', 'Reintentar vuelve a probarla con el catálogo ya corregido.'),
      ok('Descartarla con un motivo', 'Queda registrada en la auditoría, pero pierdes una venta real.'),
      bad('Ignorarla', 'La venta no entra en los reportes ni en el stock.'),
    ],
  },
  {
    id: 'rt-pc-restaurar',
    moduleId: 'pc-respaldos',
    title: 'Restaurar con cuidado',
    situation: 'Te piden restaurar un backup. La tabla muestra que el backup tiene menos ventas que los datos actuales.',
    options: [
      best('Revisar la fecha del backup y confirmar con el dueño antes de escribir la palabra de confirmación', 'Restaurar reemplaza los datos actuales: puedes perder ventas más nuevas.'),
      ok('Restaurar y luego volver a importar jornadas', 'Quizá recuperes algo, pero lo cargado a mano después del backup se pierde.'),
      bad('Restaurar sin mirar la tabla', 'La tabla existe justo para evitar reemplazar datos más nuevos.'),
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
