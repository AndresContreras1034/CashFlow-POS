import type { Simulation } from './engine';

export const SIMULATIONS: Simulation[] = [
  /* ============================================================ ESCRITORIO */
  {
    id: 'sim-pc-ventas',
    moduleId: 'pc-ventas',
    title: 'Cobrar una venta en efectivo',
    summary: 'Busca un producto, cóbralo y entrega el vuelto.',
    frame: 'pc',
    screens: [
      {
        id: 'sales',
        title: 'Ventas',
        elements: [
          { id: 'scan', kind: 'field', label: 'Escáner o búsqueda', sub: 'Código, nombre o SKU…' },
          { id: 'res1', kind: 'row', label: 'Gomitas Trululu 80 g', sub: '$ 4.200 · 38 en stock', hidden: true },
          { id: 'cart1', kind: 'row', label: 'Carrito: Gomitas Trululu 80 g × 1', sub: '$ 4.200', hidden: true },
          { id: 'total', kind: 'tile', label: 'Total', value: '$ 0' },
          { id: 'cust', kind: 'field', label: 'Cliente', sub: 'Consumidor final' },
          { id: 'pay-cash', kind: 'chip', label: 'Efectivo' },
          { id: 'pay-card', kind: 'chip', label: 'Tarjeta' },
          { id: 'pay-transfer', kind: 'chip', label: 'Transferencia' },
          { id: 'received', kind: 'field', label: 'Efectivo recibido', sub: '$ 0' },
          { id: 'change', kind: 'tile', label: 'Vuelto', value: '$ 0' },
          { id: 'confirm', kind: 'button', label: 'Confirmar venta (F9)', primary: true },
          { id: 'ok', kind: 'text', label: '✓ Venta registrada. El stock bajó y quedó en el historial.', hidden: true },
        ],
      },
    ],
    steps: [
      { screen: 'sales', target: 'scan', type: 'gomitas', say: 'Escribe el nombre del producto, o escanea su código de barras, y pulsa Enter.', show: ['res1'] },
      { screen: 'sales', target: 'res1', say: 'Toca el producto para agregarlo al carrito. Aparece abajo con su cantidad.', show: ['cart1'], set: { total: '$ 4.200' } },
      { screen: 'sales', target: 'cust', say: 'Si quieres, elige un cliente. Si lo dejas vacío, la venta queda como Consumidor final.' },
      { screen: 'sales', target: 'pay-cash', say: 'Escoge la forma de pago. Puedes usar efectivo, tarjeta o transferencia. Aquí, efectivo.' },
      { screen: 'sales', target: 'received', type: '$ 5.000', say: 'Escribe cuánto entrega el cliente. Por ejemplo, cinco mil pesos.', set: { change: '$ 800' } },
      { screen: 'sales', target: 'change', say: 'El sistema calcula el vuelto por ti: ochocientos pesos. No tienes que hacer la cuenta.' },
      { screen: 'sales', target: 'confirm', say: 'Cuando el pago cubre el total, pulsa Confirmar venta, o la tecla F9. Y listo: la venta quedó registrada.', show: ['ok'] },
    ],
  },
  {
    id: 'sim-pc-inventario',
    moduleId: 'pc-inventario',
    title: 'Crear un producto con su variante',
    summary: 'Del producto vacío a una variante lista para vender.',
    frame: 'pc',
    screens: [
      {
        id: 'list',
        title: 'Inventario',
        elements: [
          { id: 'search', kind: 'field', label: 'Buscar', sub: 'Nombre, marca, SKU o código…' },
          { id: 'new', kind: 'button', label: 'Nuevo producto', primary: true },
          { id: 'r1', kind: 'row', label: 'Gomitas Trululu 80 g', sub: '38 en stock' },
          { id: 'r2', kind: 'row', label: 'Chocolatina Jet', sub: '120 en stock' },
        ],
      },
      {
        id: 'form',
        title: 'Nuevo producto',
        elements: [
          { id: 'name', kind: 'field', label: 'Nombre', sub: 'Ej. Camiseta' },
          { id: 'category', kind: 'field', label: 'Categoría', sub: 'Elige una categoría' },
          { id: 'save', kind: 'button', label: 'Guardar producto', primary: true },
        ],
      },
      {
        id: 'detail',
        title: 'Camiseta',
        elements: [
          { id: 'novar', kind: 'text', label: 'Este producto aún no tiene variantes.' },
          { id: 'var1', kind: 'row', label: 'Camiseta azul talla M', sub: '$ 35.000 · 0 en stock', hidden: true },
          { id: 'newvar', kind: 'button', label: 'Nueva variante', primary: true },
          { id: 'stockin', kind: 'button', label: 'Registrar entrada de stock' },
          { id: 'ready', kind: 'text', label: '✓ Ya se puede vender: tiene precio y stock.', hidden: true },
        ],
      },
      {
        id: 'varform',
        title: 'Nueva variante',
        elements: [
          { id: 'price', kind: 'field', label: 'Precio de venta', sub: '$ 0' },
          { id: 'cost', kind: 'field', label: 'Costo', sub: '$ 0' },
          { id: 'barcode', kind: 'field', label: 'Código de barras', sub: 'Escanéalo o escríbelo' },
          { id: 'savevar', kind: 'button', label: 'Guardar variante', primary: true },
        ],
      },
    ],
    steps: [
      { screen: 'list', target: 'new', say: 'En Inventario, pulsa Nuevo producto.' },
      { screen: 'form', target: 'name', type: 'Camiseta', say: 'Escribe el nombre del producto. Es la idea general, por ejemplo Camiseta.' },
      { screen: 'form', target: 'category', type: 'Ropa', say: 'Elige la categoría para mantener el catálogo ordenado.' },
      { screen: 'form', target: 'save', say: 'Guarda. El producto ya existe, pero todavía no tiene variantes, y las variantes son lo que realmente se vende.' },
      { screen: 'detail', target: 'newvar', say: 'Ahora, desde el detalle del producto, pulsa Nueva variante. Por ejemplo, camiseta azul talla M.' },
      { screen: 'varform', target: 'price', type: '$ 35.000', say: 'Escribe el precio de venta de esta variante.' },
      { screen: 'varform', target: 'cost', type: '$ 18.000', say: 'Escribe lo que te cuesta. Con el costo, los reportes calculan tu ganancia.' },
      { screen: 'varform', target: 'barcode', type: '7701234567890', say: 'Escanea o escribe el código de barras. Así podrás cobrar esta variante con el lector.' },
      { screen: 'varform', target: 'savevar', say: 'Guarda la variante.', show: ['var1'], hide: ['novar'] },
      { screen: 'detail', target: 'stockin', say: 'Por último, registra el stock inicial con una entrada. Sin stock, el producto no se puede vender.', show: ['ready'] },
    ],
  },
  {
    id: 'sim-pc-caja',
    moduleId: 'pc-caja',
    title: 'Abrir y cerrar el turno de caja',
    summary: 'Abre con el monto inicial y cierra con el arqueo.',
    frame: 'pc',
    screens: [
      {
        id: 'open',
        title: 'Caja',
        elements: [
          { id: 'operator', kind: 'field', label: 'Operador', sub: 'Tu nombre' },
          { id: 'initial', kind: 'field', label: 'Monto inicial', sub: '$ 0' },
          { id: 'openbtn', kind: 'button', label: 'Abrir turno', primary: true },
        ],
      },
      {
        id: 'running',
        title: 'Turno abierto',
        elements: [
          { id: 'cashnow', kind: 'tile', label: 'Efectivo esperado', value: '$ 100.000' },
          { id: 'movement', kind: 'button', label: 'Movimiento manual' },
          { id: 'xreport', kind: 'button', label: 'Informe X' },
          { id: 'closebtn', kind: 'button', label: 'Cerrar turno', primary: true },
        ],
      },
      {
        id: 'close',
        title: 'Cerrar turno',
        elements: [
          { id: 'counted', kind: 'field', label: 'Efectivo contado', sub: 'Cuenta el dinero real' },
          { id: 'expected', kind: 'tile', label: 'Esperado por el sistema', value: '$ 412.000', hidden: true },
          { id: 'diff', kind: 'tile', label: 'Diferencia', value: '$ 0', hidden: true },
          { id: 'confirmclose', kind: 'button', label: 'Cerrar y generar Informe Z', primary: true },
        ],
      },
    ],
    steps: [
      { screen: 'open', target: 'operator', type: 'Laura', say: 'Para abrir el turno, escribe tu nombre como operador.' },
      { screen: 'open', target: 'initial', type: '$ 100.000', say: 'Escribe el monto inicial: el dinero con el que empiezas la caja.' },
      { screen: 'open', target: 'openbtn', say: 'Pulsa Abrir turno. Desde ahora, las ventas en efectivo suman solas a este turno.' },
      { screen: 'running', target: 'movement', say: 'Si entra o sale dinero que no es una venta, por ejemplo pagar un domicilio, regístralo aquí con una nota del motivo.' },
      { screen: 'running', target: 'xreport', say: 'El Informe X es una foto de cómo va el turno. Puedes verlo cuando quieras, y no cierra la caja.' },
      { screen: 'running', target: 'closebtn', say: 'Al terminar el día, pulsa Cerrar turno.' },
      { screen: 'close', target: 'counted', type: '$ 411.500', say: 'Cuenta el efectivo real y escríbelo antes de mirar lo que espera el sistema. Así el arqueo es honesto.', show: ['expected', 'diff'], set: { diff: '− $ 500' } },
      { screen: 'close', target: 'confirmclose', say: 'El sistema compara y muestra la diferencia: faltan quinientos pesos. Al cerrar se genera el Informe Z, con todo el detalle del turno.' },
    ],
  },

  /* ============================================================== CELULAR */
  {
    id: 'sim-movil-inicio',
    moduleId: 'movil-inicio',
    title: 'Conoce las pestañas',
    summary: 'Un recorrido por la barra de abajo.',
    frame: 'movil',
    screens: [
      {
        id: 'home',
        title: 'Inicio',
        elements: [
          { id: 'hello', kind: 'text', label: 'Hola, Laura. Hoy llevas 3 ventas.' },
          { id: 'tab-inicio', kind: 'nav', label: 'Inicio' },
          { id: 'tab-vender', kind: 'nav', label: 'Vender' },
          { id: 'tab-inventario', kind: 'nav', label: 'Inventario' },
          { id: 'tab-historial', kind: 'nav', label: 'Historial' },
          { id: 'tab-visitas', kind: 'nav', label: 'Visitas' },
          { id: 'tab-jornada', kind: 'nav', label: 'Jornada' },
        ],
      },
    ],
    steps: [
      { screen: 'home', target: 'tab-inicio', say: 'Abajo tienes seis pestañas. Inicio es tu resumen del día.' },
      { screen: 'home', target: 'tab-vender', say: 'En Vender registras las ventas a tus tiendas.' },
      { screen: 'home', target: 'tab-inventario', say: 'Inventario muestra cuánto te queda de cada producto.' },
      { screen: 'home', target: 'tab-historial', say: 'Historial guarda todas tus ventas, y puedes anular una si te equivocaste.' },
      { screen: 'home', target: 'tab-visitas', say: 'En Visitas dejas constancia de cada tienda que visitas, aunque no hayas vendido.' },
      { screen: 'home', target: 'tab-jornada', say: 'Y en Jornada cierras el día para entregarle todo al administrador. Todo funciona sin internet.' },
    ],
  },
  {
    id: 'sim-movil-vender',
    moduleId: 'movil-vender',
    title: 'Registrar una venta en una tienda',
    summary: 'Elige la tienda, agrega productos y confirma.',
    frame: 'movil',
    screens: [
      {
        id: 'sell',
        title: 'Vender',
        elements: [
          { id: 'store', kind: 'field', label: 'Tienda', sub: 'Elige la tienda' },
          { id: 'p1', kind: 'row', label: 'Gomitas Trululu 80 g', sub: '$ 4.200 · 38 en stock' },
          { id: 'p2', kind: 'row', label: 'Chocolatina Jet', sub: '$ 1.500 · 120 en stock' },
          { id: 'cart', kind: 'button', label: 'Ver carrito · 0', primary: true },
        ],
      },
      {
        id: 'cartview',
        title: 'Carrito',
        elements: [
          { id: 'l1', kind: 'row', label: 'Gomitas Trululu 80 g × 1', sub: '$ 4.200' },
          { id: 'l2', kind: 'row', label: 'Chocolatina Jet × 1', sub: '$ 1.500' },
          { id: 'total', kind: 'tile', label: 'Total', value: '$ 5.700' },
          { id: 'confirm', kind: 'button', label: 'Confirmar venta', primary: true },
          { id: 'ok', kind: 'text', label: '✓ Venta guardada. Tu stock ya se descontó.', hidden: true },
        ],
      },
    ],
    steps: [
      { screen: 'sell', target: 'store', type: 'La Esperanza', say: 'Primero elige la tienda a la que le vendes. Sin tienda no se puede confirmar.' },
      { screen: 'sell', target: 'p1', say: 'Toca un producto para agregarlo. El contador del carrito sube.', set: { cart: 'Ver carrito · 1' } },
      { screen: 'sell', target: 'p2', say: 'Toca otro producto para sumarlo. Si buscas uno, escribe su nombre o su código.', set: { cart: 'Ver carrito · 2' } },
      { screen: 'sell', target: 'cart', say: 'Cuando termines, abre el carrito para revisar las cantidades.' },
      { screen: 'cartview', target: 'confirm', say: 'Si todo está bien, confirma. La venta queda en el historial y el stock se descuenta al instante, aunque no tengas internet.', show: ['ok'] },
    ],
  },
  {
    id: 'sim-movil-visitas',
    moduleId: 'movil-visitas',
    title: 'Registrar una visita sin venta',
    summary: 'Deja constancia cuando no vendiste.',
    frame: 'movil',
    screens: [
      {
        id: 'visit',
        title: 'Visitas',
        elements: [
          { id: 'store', kind: 'field', label: 'Tienda', sub: 'Elige la tienda' },
          { id: 'date', kind: 'field', label: 'Fecha', value: 'Hoy' },
          { id: 'o-closed', kind: 'chip', label: 'Local cerrado' },
          { id: 'o-nosale', kind: 'chip', label: 'Sin venta' },
          { id: 'o-notfound', kind: 'chip', label: 'No encontrado' },
          { id: 'o-resched', kind: 'chip', label: 'Reagendar' },
          { id: 'reason', kind: 'field', label: 'Motivo', sub: '¿Por qué no hubo venta?', hidden: true },
          { id: 'save', kind: 'button', label: 'Guardar informe', primary: true },
          { id: 'ok', kind: 'text', label: '✓ Informe guardado. Tu administrador lo verá al cerrar la jornada.', hidden: true },
        ],
      },
    ],
    steps: [
      { screen: 'visit', target: 'store', type: 'Tienda Don Pepe', say: 'Abre la pestaña Visitas y elige la tienda que visitaste.' },
      { screen: 'visit', target: 'date', say: 'La fecha viene en hoy. Cámbiala solo si registras una visita de otro día.' },
      { screen: 'visit', target: 'o-nosale', say: 'Escoge el resultado. Aquí fuiste, pero no vendiste.', show: ['reason'] },
      { screen: 'visit', target: 'reason', type: 'Todavía tiene inventario', say: 'Escribe el motivo. Le sirve a tu administrador para entender cómo va la ruta.' },
      { screen: 'visit', target: 'save', say: 'Guarda el informe. Así queda constancia de la visita.', show: ['ok'] },
    ],
  },
  {
    id: 'sim-movil-cierre',
    moduleId: 'movil-cierre',
    title: 'Cerrar la jornada',
    summary: 'Entrega tu día de trabajo al administrador.',
    frame: 'movil',
    screens: [
      {
        id: 'day',
        title: 'Jornada',
        elements: [
          { id: 'sales', kind: 'tile', label: 'Ventas', value: '7' },
          { id: 'money', kind: 'tile', label: 'Dinero', value: '$ 184.500' },
          { id: 'reports', kind: 'tile', label: 'Informes', value: '2' },
          { id: 'close', kind: 'button', label: 'Cerrar jornada y guardar', primary: true },
          { id: 'resave', kind: 'button', label: 'Volver a guardar la última' },
        ],
      },
      {
        id: 'saved',
        title: 'Jornada cerrada',
        elements: [
          { id: 'file', kind: 'row', label: 'Jornada_2026-12-12_18-30_Tu-nombre.json', sub: 'Guardado en tu celular' },
          { id: 'send', kind: 'button', label: 'Enviar a mi administrador', primary: true },
        ],
      },
    ],
    steps: [
      { screen: 'day', target: 'money', say: 'Antes de cerrar, revisa el resumen: cuántas ventas, cuánto dinero y cuántos informes llevas.' },
      { screen: 'day', target: 'close', say: 'Pulsa Cerrar jornada y guardar. Se crea un archivo con todo tu día.' },
      { screen: 'saved', target: 'file', say: 'Este archivo es tu día de trabajo. Guárdalo en un lugar donde lo encuentres.' },
      { screen: 'saved', target: 'send', say: 'Envíaselo a tu administrador. Con él se actualiza el stock con tus ventas. Si no lo guardaste, usa Volver a guardar la última.' },
    ],
  },
];

export const simulationsFor = (moduleId: string): Simulation[] =>
  SIMULATIONS.filter(sim => sim.moduleId === moduleId);
