/**
 * Recorridos sobre pantallazos reales de la app del vendedor.
 * Las zonas están en píxeles de la imagen (540 x 1108): [x, y, ancho, alto].
 * Si cambia una pantalla, hay que volver a capturarla y ajustar sus zonas.
 */
export const SHOT_WIDTH = 540;
export const SHOT_HEIGHT = 1108;
export const shotUrl = (shot: Shot): string => `/capacitacion/pantallas/${shot}.jpg`;

export type Shot =
  | 'inicio' | 'vender' | 'carrito' | 'venta-ok' | 'inventario' | 'historial' | 'visitas' | 'jornada';

export type Spot = [number, number, number, number];

export interface GuideStep {
  shot: Shot;
  spot: Spot;
  title: string;
  /** Lo que se muestra y se lee en voz alta durante el recorrido. */
  text: string;
  /** La orden en modo práctica: no debe revelar dónde tocar. */
  task: string;
}

const tab = (index: number): Spot => [4 + index * 89, 1026, 88, 62];

export const GUIDES: Record<string, GuideStep[]> = {
  'movil-inicio': [
    { shot: 'inicio', spot: [20, 80, 500, 278], title: 'Tu resumen del día', text: 'Aquí ves cuánto llevas vendido y todavía no has enviado.', task: 'Toca donde se ve lo que llevas vendido sin enviar.' },
    { shot: 'inicio', spot: [40, 290, 225, 49], title: 'Vender rápido', text: 'Este botón abre una venta nueva sin buscar la pestaña.', task: 'Empieza una venta nueva desde el resumen.' },
    { shot: 'inicio', spot: tab(2), title: 'Inventario', text: 'Abajo están las pestañas. Inventario muestra lo que llevas para vender.', task: 'Ve a mirar lo que llevas para vender.' },
    { shot: 'inicio', spot: tab(5), title: 'Jornada', text: 'Al final del día, en Jornada entregas tus ventas al administrador.', task: '¿Dónde entregas las ventas al final del día?' },
  ],
  'movil-vender': [
    { shot: 'vender', spot: [18, 162, 504, 47], title: 'Elige la tienda', text: 'Antes de vender, revisa que sea la tienda correcta.', task: 'Cambia la tienda a la que le vas a vender.' },
    { shot: 'vender', spot: [18, 441, 504, 68], title: 'Agrega productos', text: 'Cada toque suma una unidad. El número rojo muestra cuántas llevas.', task: 'Agrega otra Chocolatina.' },
    { shot: 'vender', spot: [12, 956, 516, 52], title: 'Abre el carrito', text: 'Cuando tengas todo, abre el carrito para revisar y cobrar.', task: 'Revisa lo que lleva la tienda antes de cobrar.' },
    { shot: 'carrito', spot: [17, 614, 506, 44], title: 'Llena el pago', text: 'Si pagan completo, este botón escribe el total por ti.', task: 'La tienda paga todo: escribe el total con un toque.' },
    { shot: 'carrito', spot: [17, 938, 506, 54], title: 'Confirma la venta', text: 'El botón se activa cuando los pagos suman el total.', task: 'Termina la venta.' },
    { shot: 'venta-ok', spot: [18, 130, 504, 112], title: 'Venta registrada', text: 'La venta quedó guardada en tu celular, aunque no tengas internet.', task: '¿Dónde se confirma que la venta quedó guardada?' },
  ],
  'movil-inventario': [
    { shot: 'inventario', spot: [18, 166, 504, 66], title: 'Alertas de existencias', text: 'Cuántos productos están por acabarse y cuántos se agotaron.', task: 'Mira cuántos productos están por acabarse.' },
    { shot: 'inventario', spot: [18, 370, 404, 46], title: 'Buscar', text: 'Escribe parte del nombre para encontrar un producto.', task: 'Busca un producto por su nombre.' },
    { shot: 'jornada', spot: [35, 778, 464, 46], title: 'Recibir inventario nuevo', text: 'Cuando el administrador te mande el inventario, cárgalo desde Jornada.', task: 'Te llegó un inventario nuevo. Cárgalo.' },
  ],
  'movil-visitas': [
    { shot: 'visitas', spot: [20, 147, 500, 47], title: 'Tienda nueva', text: 'Si encuentras un cliente nuevo, créalo aquí.', task: 'Encontraste un cliente nuevo. Regístralo.' },
    { shot: 'visitas', spot: [35, 460, 470, 49], title: 'Resultado de la visita', text: 'Si no hubo venta, elige qué pasó y el motivo.', task: 'No te compraron. Indica qué pasó.' },
    { shot: 'visitas', spot: [35, 642, 470, 47], title: 'Guardar el informe', text: 'El informe viaja con tu jornada al administrador.', task: 'Guarda el informe de la visita.' },
  ],
  'movil-cierre': [
    { shot: 'jornada', spot: [35, 214, 464, 24], title: 'Revisa lo pendiente', text: 'Antes de cerrar, confirma cuántas ventas y cuánto dinero vas a entregar.', task: '¿Dónde ves cuánto vas a entregar?' },
    { shot: 'jornada', spot: [35, 251, 464, 46], title: 'Cerrar y guardar', text: 'Crea el archivo de tu día. Hazlo cuando ya no vayas a vender más.', task: 'Terminaste de vender. Cierra tu día.' },
    { shot: 'jornada', spot: [35, 363, 464, 46], title: 'Enviar', text: 'Comparte el archivo por el medio que te indique tu administrador.', task: 'Envía la jornada a tu administrador.' },
    { shot: 'jornada', spot: [35, 307, 464, 45], title: 'Si no la guardaste', text: 'Puedes volver a guardar la última. No se pierde nada.', task: 'Cerraste sin guardar el archivo. Recupéralo.' },
  ],
  'movil-historial': [
    { shot: 'historial', spot: [14, 122, 512, 45], title: 'Elige el periodo', text: 'Abre en Hoy. Puedes ver ayer, los últimos siete días o todo.', task: 'Quieres ver ventas de otros días.' },
    { shot: 'historial', spot: [276, 181, 250, 82], title: 'Total vendido', text: 'La suma de las ventas completadas del periodo.', task: 'Toca el total que has vendido.' },
    { shot: 'historial', spot: [14, 358, 512, 92], title: 'Detalle de la venta', text: 'Toca una venta para ver sus productos y pagos.', task: 'Revisa qué llevó Tienda Uno.' },
  ],
};

export const guideFor = (moduleId: string): GuideStep[] => GUIDES[moduleId] ?? [];

/** ¿El toque cayó en la zona? Se deja un margen para dedos grandes. */
export function hits(spot: Spot, x: number, y: number, margin = 14): boolean {
  const [left, top, width, height] = spot;
  return x >= left - margin && x <= left + width + margin && y >= top - margin && y <= top + height + margin;
}
