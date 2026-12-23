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

export const SCENARIOS: Challenge[] = [
  /* ================================================================== CELULAR */
  {
    id: 'rt-mv-sin-senal',
    moduleId: 'movil-inicio',
    title: 'Sin señal en la ruta',
    situation: 'Llegas a una zona sin señal y una tienda quiere comprarte.',
    options: [
      best('Vender normal: los datos viven en tu celular', 'La app funciona sin internet: guarda la venta en tu celular y la envía sola cuando vuelva la señal.'),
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
      ok('Pedirle al administrador que la agregue a tu ruta', 'Funciona, pero tarda; desde Visitas queda al instante.'),
      bad('Venderle como si fuera otra tienda de tu lista', 'La venta quedaría en el cliente equivocado y tu administrador vería datos falsos.'),
    ],
  },
  {
    id: 'rt-mv-agotado',
    moduleId: 'movil-vender',
    title: 'Producto agotado',
    situation: 'La tienda pide Chocolatina, pero en tu pantalla aparece «Agotado». Ayer el administrador publicó un inventario nuevo.',
    options: [
      best('Revisar en la pestaña Hoy que el celular esté sincronizado, para recibir el inventario nuevo', 'Tu stock sale del último inventario que bajó tu celular: si no ha sincronizado, sigues con el viejo.'),
      ok('Venderle otros productos y avisar al administrador', 'Es un plan B razonable, pero primero descarta que solo faltaba sincronizar.'),
      bad('Esperar al día siguiente para ver si aparece', 'Pierdes la venta: el inventario se actualiza al sincronizar, no con el tiempo.'),
    ],
  },
  {
    id: 'rt-mv-stock-bajo',
    moduleId: 'movil-inventario',
    title: 'Cuatro unidades',
    situation: 'Ves las gomitas con 4 unidades en el inventario.',
    options: [
      best('Es stock bajo: todavía se puede vender, pero conviene avisar que falta reponer', 'Con 5 unidades o menos se muestra como bajo; con 0 aparece agotado.'),
      ok('Está agotado y no se puede vender', 'No: agotado es 0. Con 4 aún puedes vender.'),
      bad('Es un error de la app', 'Es una alerta normal de stock bajo.'),
    ],
  },
  {
    id: 'rt-mv-archivo-malo',
    moduleId: 'movil-inventario',
    title: 'Un archivo que no es de inventario',
    situation: 'Sin conexión con Drive, intentas cargar un inventario desde un archivo, pero la app dice que no es de inventario.',
    options: [
      best('Pedirle a tu administrador el archivo de inventario correcto', 'La app no cambió nada: tu inventario anterior sigue intacto.'),
      ok('Intentar el mismo archivo varias veces', 'El resultado será el mismo: el archivo no es el correcto.'),
      bad('Reinstalar la app', 'Podrías perder lo que aún no has enviado. No hace falta.'),
    ],
  },
  {
    id: 'rt-mv-devolucion',
    moduleId: 'movil-informes',
    title: 'Una tienda te devuelve producto vencido',
    situation: 'La dueña de una tienda te entrega cajas de producto vencido.',
    options: [
      best('Crear un informe de devolución con el motivo «Producto vencido» y las cantidades', 'La oficina queda avisada y decide qué hacer con el producto.'),
      ok('Avisar por mensaje y no registrar nada', 'El mensaje se pierde: el informe es lo que viaja con tu jornada.'),
      bad('Sumar el producto de nuevo a tu inventario', 'El informe no repone el inventario, y el producto vencido no debe volver a venderse.'),
    ],
  },
  {
    id: 'rt-mv-agenda-atrasada',
    moduleId: 'movil-agenda',
    title: 'Ayer no alcanzaste una tienda',
    situation: 'Hoy abres tu agenda y ves una visita en «Atrasado»: era de ayer y no la hiciste.',
    options: [
      best('Visitarla hoy desde la agenda y vender o registrar la visita', 'Al vender o registrar la visita hoy, la tienda queda atendida y sale de «Atrasado».'),
      ok('Ignorarla hasta que la oficina te avise', 'Sigue en atrasado y la tienda se queda sin atender.'),
      bad('Marcarla hecha sin pasar por la tienda', 'La agenda no se marca a mano: solo cuenta lo que de verdad registraste.'),
    ],
  },
  {
    id: 'rt-mv-entrega-cerrada',
    moduleId: 'movil-entregas',
    title: 'Llegas a entregar y la tienda está cerrada',
    situation: 'Tienes una entrega en tu agenda, pero la persiana está abajo y nadie contesta.',
    options: [
      best('Marcar «No entregado» con el motivo «Tienda cerrada»', 'La oficina queda enterada y puede reprogramarla.'),
      ok('Dejarla pendiente sin anotar nada', 'Nadie sabría qué pasó con ese pedido.'),
      bad('Marcarla «Entregado» para cerrar la lista', 'Sería un dato falso: la oficina creería que el cliente ya recibió.'),
    ],
  },
  {
    id: 'rt-mv-cerrado',
    moduleId: 'movil-visitas',
    title: 'Local cerrado',
    situation: 'Llegas a una tienda de tu ruta y está cerrada.',
    options: [
      best('Registrar la visita con el resultado «Local cerrado»', 'Queda constancia para el administrador de que fuiste.'),
      ok('Avisarle por mensaje y no registrar nada', 'El mensaje se pierde: el informe de visita es lo que viaja al administrador.'),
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
    situation: 'Estabas vendiendo sin señal y el celular se apagó. Al prenderlo no sabes si tus ventas siguen ahí.',
    options: [
      best('Abrir la app, entrar con tu PIN y revisar el Historial y la pestaña Hoy', 'Las ventas se guardan en el celular al instante: siguen ahí y se enviarán solas cuando haya señal.'),
      ok('Rehacer todas las ventas del día', 'No hace falta: las ventas siguen guardadas y repetirlas las duplicaría.'),
      bad('Borrar los datos de la app para empezar limpio', 'Perderías lo que aún no se ha enviado.'),
    ],
  },
  {
    id: 'rt-mv-celular-nuevo',
    moduleId: 'movil-cierre',
    title: 'Un celular nuevo',
    situation: 'Te robaron el celular y el administrador te da uno nuevo. Tenías ventas que aún no se habían enviado.',
    options: [
      best('Configurar el celular nuevo y tocar «Restaurar en un celular nuevo» con tu último respaldo', 'El respaldo es lo único que recupera lo que no se había enviado.'),
      ok('Empezar de cero y avisarle al administrador', 'Funciona para vender, pero esas ventas sin enviar se pierden.'),
      bad('No decir nada', 'El administrador no sabrá que falta una parte de tu día.'),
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
