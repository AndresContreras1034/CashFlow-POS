import type { Simulation } from './engine';

export const SIMULATIONS: Simulation[] = [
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
    id: 'sim-pc-drive',
    moduleId: 'pc-drive',
    title: 'Traer las jornadas de Drive',
    summary: 'Sincroniza, revisa lo que llegó y agrégalo.',
    frame: 'pc',
    screens: [
      {
        id: 'panel',
        title: 'Trabajadores · Recepción de jornadas',
        elements: [
          { id: 'saved', kind: 'text', label: 'Clave guardada' },
          { id: 'sync', kind: 'button', label: 'Sincronizar ahora' },
          { id: 'load', kind: 'button', label: 'Traer de Drive (2 nuevas)', primary: true },
        ],
      },
      {
        id: 'review',
        title: 'Revisa antes de agregar',
        elements: [
          { id: 'j1', kind: 'row', label: 'Luis Pérez · 21 dic', sub: 'Lista · 9 visitas · $ 184.500' },
          { id: 'j2', kind: 'row', label: 'Ana Gómez · 21 dic', sub: 'Lista · 7 visitas · $ 96.000' },
          { id: 'pair', kind: 'button', label: 'Aceptar este celular' },
          { id: 'add', kind: 'button', label: 'Agregar 2 jornada(s)', primary: true },
          { id: 'ok', kind: 'text', label: '✓ 2 jornadas guardadas. Lo que falle queda en Ventas por resolver.', hidden: true },
        ],
      },
    ],
    steps: [
      { screen: 'panel', target: 'saved', say: 'La conexión con Drive ya está configurada: la clave solo se muestra como Clave guardada.' },
      { screen: 'panel', target: 'sync', say: 'Sincronizar ahora publica el inventario a los celulares y revisa las jornadas nuevas.' },
      { screen: 'panel', target: 'load', say: 'Cuando hay jornadas esperando, pulsa Traer de Drive.' },
      { screen: 'review', target: 'j1', say: 'Revisa cada jornada: vendedor, día, visitas y total. Nada se guarda todavía.' },
      { screen: 'review', target: 'add', say: 'Si todo está bien, pulsa Agregar. Si un celular llega con otra clave, primero tendrás que aceptarlo.', show: ['ok'] },
    ],
  },
];

export const simulationsFor = (moduleId: string): Simulation[] =>
  SIMULATIONS.filter(sim => sim.moduleId === moduleId);
