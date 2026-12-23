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
    id: 'abono',
    term: 'Abono',
    definition: 'Pago parcial de una deuda. Reduce el saldo pendiente pero no la cierra mientras quede algo por pagar.',
    example: 'Debes $500.000 a un proveedor y abonas $200.000: el saldo pendiente queda en $300.000.',
  },
  {
    id: 'ajuste',
    term: 'Ajuste de stock',
    definition: 'Corrección del stock de una variante a un valor exacto. Se usa cuando el conteo físico no coincide con el sistema. Siempre queda en el kardex con su motivo.',
  },
  {
    id: 'anulacion',
    term: 'Anulación',
    definition: 'Cancelar una venta registrada por error. Repone el stock y exige escribir el motivo. No se puede deshacer.',
  },
  {
    id: 'ausencia',
    term: 'Ausencia («No trabajó»)',
    definition: 'Marca que se pone a un vendedor en un día sin jornada porque no trabajó. Así ese día no cuenta como pendiente.',
  },
  {
    id: 'drive',
    term: 'Conexión con Drive',
    definition: 'Forma en que las jornadas viajan del celular al computador y los datos del computador a los celulares: por internet, mediante un script de Google. Se configura en Trabajadores con la dirección del script y su clave.',
    example: 'La clave se guarda en el Administrador de credenciales de Windows; en pantalla solo se ve «Clave guardada».',
  },
  {
    id: 'faltante',
    term: 'Faltante (stock negativo)',
    definition: 'Producto cuyo stock quedó por debajo de cero porque llegaron ventas del celular sin existencias en el sistema. En Inventario → Faltantes se ve como lo que se debe a las tiendas.',
    example: 'Si el stock es −12, se deben 12 unidades.',
  },
  {
    id: 'firma',
    term: 'Firma de jornadas',
    definition: 'Cada jornada llega firmada por el celular que la hizo. El computador solo acepta las de celulares vinculados, y puedes exigir firma en todas.',
  },
  {
    id: 'huella',
    term: 'Huella del celular',
    definition: 'Código corto que identifica la clave de un celular. Al vincularlo o aceptarlo, confirma con el vendedor que es su celular; la huella sirve para distinguir un celular de otro.',
  },
  {
    id: 'pedido-hecho',
    term: 'Registrar pedido',
    definition: 'Botón «Registrar pedido» de Inventario → Faltantes que anota lo que ya pediste al proveedor. No sube el stock: lo hace la recepción de la mercancía.',
  },
  {
    id: 'venta-por-resolver',
    term: 'Venta por resolver',
    definition: 'Venta de una jornada que no se pudo guardar. Aparece en Trabajadores → Ventas por resolver con su motivo, y puedes reintentarla o descartarla con un motivo.',
  },
  {
    id: 'vincular-celular',
    term: 'Vincular celular',
    definition: 'Registrar un celular como de confianza al recibir su primera jornada firmada. Si llega con otra clave, se pide «Aceptar este celular».',
  },
  {
    id: 'auditoria',
    term: 'Auditoría',
    definition: 'Registro de solo lectura de lo que ocurre en el sistema: quién hizo qué y cuándo. Nadie puede editarlo ni borrarlo.',
  },
  {
    id: 'backup',
    term: 'Copia de seguridad (backup)',
    definition: 'Copia de toda tu información en un archivo aparte. Si el equipo falla o se daña, la restauras y recuperas el negocio.',
    example: 'Programa una copia diaria y guarda una también fuera del computador (memoria USB o nube).',
  },
  {
    id: 'codigo-barras',
    term: 'Código de barras',
    definition: 'Número impreso en el producto que el escáner lee para encontrarlo al instante. Cada variante tiene el suyo.',
  },
  {
    id: 'costo',
    term: 'Costo',
    definition: 'Lo que te cuesta a ti cada unidad (lo que pagas al proveedor). Con el precio de venta permite calcular el margen.',
  },
  {
    id: 'deuda',
    term: 'Deuda (obligación)',
    definition: 'Dinero que el negocio debe pagar: a un proveedor, un arriendo, un servicio. Tiene acreedor, monto, fecha de vencimiento y abonos.',
  },
  {
    id: 'entrada',
    term: 'Entrada de stock',
    definition: 'Movimiento que suma unidades a una variante, por ejemplo cuando llega mercancía del proveedor.',
  },
  {
    id: 'id-instalacion',
    term: 'ID de instalación',
    definition: 'Código único de este computador que identifica tu instalación. La licencia se emite para ese ID y no funciona en otro equipo.',
    example: 'Lo copias en Ajustes y se lo envías a quien emite tu licencia.',
  },
  {
    id: 'iva-incluido',
    term: 'Impuesto incluido',
    definition: 'Forma de trabajar en la que el precio que ves ya contiene el impuesto (IVA). No se suma al final del cobro.',
  },
  {
    id: 'jornada',
    term: 'Jornada',
    definition: 'Día de trabajo de un vendedor en ruta: sus ventas y visitas. El celular la sube a Drive y el computador la trae para que la revises y la agregues.',
  },
  {
    id: 'kardex',
    term: 'Kardex',
    definition: 'Historial de todos los movimientos de stock de un producto: entradas, salidas, ventas y ajustes, con fecha, motivo y responsable.',
  },
  {
    id: 'licencia',
    term: 'Licencia',
    definition: 'Archivo firmado que activa el programa en un equipo. Puede ser de compra (para siempre) o de alquiler (con fecha de vencimiento).',
  },
  {
    id: 'margen',
    term: 'Margen',
    definition: 'Ganancia de un producto: la diferencia entre el precio de venta y el costo, normalmente como porcentaje.',
    example: 'Costo $6.000 y precio $10.000: ganas $4.000, un margen del 40 % sobre el precio.',
  },
  {
    id: 'operador',
    term: 'Operador',
    definition: 'Nombre de la persona que está usando el equipo. Aparece como autor en la auditoría.',
  },
  {
    id: 'reembolso',
    term: 'Devolución',
    definition: 'Devolver una venta ya entregada. Repone el stock y deja constancia; a diferencia de anular, el producto ya había salido del negocio.',
  },
  {
    id: 'ruta',
    term: 'Ruta',
    definition: 'Conjunto de tiendas que visita un vendedor. La armas en Trabajadores → Tiendas y rutas eligiendo el vendedor encargado de cada tienda.',
  },
  {
    id: 'sku',
    term: 'SKU',
    definition: 'Código interno que tú le pones a una variante para reconocerla (por ejemplo CAM-AZ-M). No tiene que ser un código de barras.',
  },
  {
    id: 'stock',
    term: 'Stock',
    definition: 'Cantidad de unidades disponibles de una variante. Sube con las entradas y baja con las ventas y salidas.',
  },
  {
    id: 'stock-minimo',
    term: 'Stock mínimo',
    definition: 'Cantidad por debajo de la cual el sistema te avisa que toca reponer. Cada variante tiene el suyo.',
    example: 'Si el mínimo es 5 y quedan 4, la variante aparece como stock bajo.',
  },
  {
    id: 'variante',
    term: 'Variante',
    definition: 'Versión vendible de un producto (talla, color, sabor…). Tiene su propio precio, costo, stock y código de barras.',
    example: 'El producto “Camiseta” tiene las variantes Azul-M, Azul-L y Roja-M.',
  },
  {
    id: 'visita',
    term: 'Visita',
    definition: 'Registro de que el vendedor pasó por una tienda, con su resultado: venta realizada, local cerrado, sin venta, no encontrado o reagendar.',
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
