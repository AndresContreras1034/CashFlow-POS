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
    definition: 'Cancelar una venta registrada por error. Repone el stock y, si hubo efectivo, lo devuelve del turno actual. Exige escribir el motivo y no se puede deshacer.',
  },
  {
    id: 'arqueo',
    term: 'Arqueo',
    definition: 'Contar el efectivo real de la caja al cerrar el turno y compararlo con lo que el sistema espera.',
    example: 'El sistema espera $480.000 y cuentas $475.000: hay un faltante de $5.000 que queda en el Informe Z.',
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
    id: 'carrito',
    term: 'Carrito',
    definition: 'Lista de productos de una venta que aún no está cobrada. Hasta que se confirma el pago no descuenta stock.',
  },
  {
    id: 'codigo-barras',
    term: 'Código de barras',
    definition: 'Número impreso en el producto que el escáner lee para encontrarlo al instante. Cada variante tiene el suyo.',
  },
  {
    id: 'cortesia',
    term: 'Venta de cortesía',
    definition: 'Entrega de productos sin cobro. El total queda en $0, descuenta stock y exige escribir el motivo; queda marcada en el historial.',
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
    id: 'informe-x',
    term: 'Informe X',
    definition: 'Foto del turno de caja abierto. No lo cierra: sirve para revisar cómo va la caja en cualquier momento.',
  },
  {
    id: 'informe-z',
    term: 'Informe Z',
    definition: 'Resumen definitivo que se genera al cerrar el turno: ventas, movimientos, efectivo esperado, contado y diferencia.',
  },
  {
    id: 'iva-incluido',
    term: 'Impuesto incluido',
    definition: 'Forma de trabajar en la que el precio que ves ya contiene el impuesto (IVA). No se suma al final del cobro.',
  },
  {
    id: 'jornada',
    term: 'Jornada',
    definition: 'Día de trabajo de un vendedor en ruta: sus ventas y visitas. Al cerrarla se guarda un archivo para el administrador.',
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
    id: 'movimiento-manual',
    term: 'Movimiento manual de caja',
    definition: 'Dinero que entra o sale de la caja sin ser una venta, por ejemplo pagar un domicilio. Lleva una nota con el motivo.',
  },
  {
    id: 'operador',
    term: 'Operador',
    definition: 'El usuario que inició sesión con su PIN. Aparece como autor de los movimientos y de la auditoría. Si un cajero necesita anular una venta, un supervisor escribe su PIN para autorizarlo una sola vez.',
  },
  {
    id: 'reembolso',
    term: 'Reembolso (devolución)',
    definition: 'Devolver el dinero de una venta ya entregada. Repone el stock y deja constancia; a diferencia de anular, el producto ya salió del negocio.',
  },
  {
    id: 'ruta',
    term: 'Ruta',
    definition: 'Conjunto de tiendas que un vendedor visita. En el celular puedes abrirla por etapas en Google Maps.',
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
    id: 'toma-inventario',
    term: 'Toma de inventario',
    definition: 'Conteo físico de la mercancía comparado con el sistema. Cuentas sin ver el stock del sistema; al final se aplican todas las diferencias juntas.',
  },
  {
    id: 'turno',
    term: 'Turno de caja',
    definition: 'Periodo entre abrir y cerrar la caja, con un monto inicial. Todo el efectivo de ese periodo se controla dentro del turno.',
  },
  {
    id: 'variante',
    term: 'Variante',
    definition: 'Versión vendible de un producto (talla, color, sabor…). Tiene su propio precio, costo, stock y código de barras.',
    example: 'El producto “Camiseta” tiene las variantes Azul-M, Azul-L y Roja-M.',
  },
  {
    id: 'venta-espera',
    term: 'Venta en espera',
    definition: 'Carrito guardado para atender a otro cliente y retomarlo después. No está registrada ni reserva stock.',
  },
  {
    id: 'visita',
    term: 'Visita',
    definition: 'Registro de que el vendedor pasó por una tienda, con su resultado: venta realizada, local cerrado, sin venta, no encontrado o reagendar.',
  },
  {
    id: 'vuelto',
    term: 'Vuelto',
    definition: 'Dinero que devuelves al cliente cuando entrega más efectivo del total. El sistema lo calcula solo.',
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
