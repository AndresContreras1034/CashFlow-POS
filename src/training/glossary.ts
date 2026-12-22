export interface GlossaryTerm {
  id: string;
  term: string;
  definition: string;
  /** Un ejemplo corto con números o una situación real. */
  example?: string;
}

/** Glosario de la capacitación. Ordenado por término al mostrarse. */
export const GLOSSARY: GlossaryTerm[] = [
  {
    id: 'carrito',
    term: 'Carrito',
    definition: 'Lista de productos de una venta que aún no está cobrada. Hasta que cobras, no descuenta stock.',
  },
  {
    id: 'conexion-drive',
    term: 'Conexión con Drive',
    definition: 'Vínculo directo entre tu celular y el Drive del administrador, que se hace con el enlace o código de conexión. Con él, tus ventas suben solas y recibes el inventario y tus tiendas.',
    example: 'En la primera pantalla escribes tu nombre y tocas «Conectar con Drive».',
  },
  {
    id: 'jornada',
    term: 'Jornada',
    definition: 'Día de trabajo de un vendedor en ruta: sus ventas y visitas. Cada jornada se envía firmada por tu celular al administrador.',
  },
  {
    id: 'llegada-salida',
    term: 'Llegada y salida',
    definition: 'La hora a la que llegas a una tienda (al escogerla en Vender) y a la que sales («Ya salí»). Con el resultado de la visita, le sirven al administrador para ver cómo va la ruta.',
  },
  {
    id: 'pin',
    term: 'PIN',
    definition: 'Cuatro números que solo tú sabes y que protegen tu app. Se pide al abrirla y al volver tras más de 5 minutos. Si lo olvidas, el administrador puede autorizar que crees uno nuevo.',
  },
  {
    id: 'respaldo',
    term: 'Respaldo del celular',
    definition: 'Archivo con tus ventas y datos del celular, que se guarda aparte. Si el celular se pierde o se daña, se restaura en uno nuevo y recuperas lo que aún no se había enviado.',
    example: 'En Hoy tocas «Guardar respaldo» y lo subes a Drive o te lo envías por correo.',
  },
  {
    id: 'ruta',
    term: 'Ruta',
    definition: 'Conjunto de tiendas que un vendedor visita. En el celular puedes abrirla por etapas en Google Maps.',
  },
  {
    id: 'sin-conexion',
    term: 'Trabajo sin internet',
    definition: 'La app guarda todo en tu celular, así que puedes vender sin señal. Lo pendiente espera y se envía solo cuando regresa la conexión.',
  },
  {
    id: 'sincronizacion',
    term: 'Sincronización',
    definition: 'Intercambio automático con Drive, cada minuto mientras la app está abierta: sube tus ventas, visitas y ubicación, y baja el inventario y tus tiendas.',
    example: 'El punto de estado en Hoy dice «Sincronizado» cuando todo llegó.',
  },
  {
    id: 'stock',
    term: 'Stock',
    definition: 'Cantidad de unidades disponibles de un producto. Baja con tus ventas y se renueva con cada inventario nuevo del administrador.',
  },
  {
    id: 'stock-minimo',
    term: 'Stock bajo',
    definition: 'En el celular, un producto con 5 unidades o menos se marca como stock bajo para avisarte que toca reponer. Con 0 aparece agotado.',
  },
  {
    id: 'variante',
    term: 'Variante',
    definition: 'Versión vendible de un producto (tamaño, sabor…). Tiene su propio precio y stock.',
    example: 'El producto «Galletas» puede tener las variantes «x 12» y «x 24».',
  },
  {
    id: 'visita',
    term: 'Visita',
    definition: 'Registro de que el vendedor pasó por una tienda, con su resultado: venta realizada, local cerrado, sin venta, no encontrado o reagendar.',
  },
  {
    id: 'vuelto',
    term: 'Vuelto',
    definition: 'Dinero que devuelves al cliente cuando entrega más efectivo del total. La app lo calcula sola.',
    example: 'Total $18.500, el cliente da $20.000: el vuelto es $1.500.',
  },
];

const normalize = (text: string) =>
  text.toLocaleLowerCase('es').normalize('NFD').replace(/[̀-ͯ]/g, '');

export function glossaryById(id: string): GlossaryTerm | undefined {
  return GLOSSARY.find(term => term.id === id);
}

/** Orden alfabético en español y búsqueda sin tildes ni mayúsculas. */
export function searchGlossary(query: string): GlossaryTerm[] {
  const needle = normalize(query.trim());
  return [...GLOSSARY]
    .filter(term => !needle
      || normalize(term.term).includes(needle)
      || normalize(term.definition).includes(needle))
    .sort((a, b) => a.term.localeCompare(b.term, 'es'));
}
