import { describe, expect, it } from 'vitest';
import {
  buildInventoryRows, classifyStock, countStates, describeStock, emptyMessage, formatQuantity, matchesFilter,
  rowState, searchRows, sortRows, splitBoxes, variantTitle, visibleVariants, type InventoryRow,
} from './inventoryView';

const src = (id: number, name: string, stock: number, extra: Record<string, unknown> = {}) =>
  ({ id, barcode: `B${id}`, name, price: 150_000, stock, ...extra });
const rows = (list: ReturnType<typeof src>[]) => buildInventoryRows(list, 5);

describe('clasificación agotado / poco / disponible', () => {
  it('0 y negativos son agotado; por debajo del mínimo es poco; desde el mínimo, disponible', () => {
    expect(classifyStock(0, 5)).toBe('out_of_stock');
    expect(classifyStock(-3, 5)).toBe('out_of_stock');
    expect(classifyStock(1, 5)).toBe('low');
    expect(classifyStock(4, 5)).toBe('low');
    expect(classifyStock(5, 5)).toBe('ok');
    expect(classifyStock(40, 5)).toBe('ok');
  });
});

describe('conteo de tarjetas = lista filtrada', () => {
  const list = rows([src(1, 'Papas', 0), src(2, 'Gaseosa', -2), src(3, 'Dulce', 3), src(4, 'Arroz', 9), src(5, 'Sal', 1)]);
  it('cuenta productos con la misma regla que el filtro', () => {
    const counts = countStates(list);
    expect(counts).toEqual({ low: 2, out: 2 });
    expect(list.filter(r => matchesFilter(r, 'low'))).toHaveLength(counts.low);
    expect(list.filter(r => matchesFilter(r, 'out_of_stock'))).toHaveLength(counts.out);
    expect(list.filter(r => matchesFilter(r, ''))).toHaveLength(5);
    expect(list.filter(r => matchesFilter(r, 'ok'))).toHaveLength(1);
  });
  it('bajo y agotado no se mezclan (el bajo es mayor que 0)', () => {
    const low = list.filter(r => matchesFilter(r, 'low')).map(r => r.name);
    expect(low).toEqual(['Dulce', 'Sal']);
  });
  it('con filtro activo salen primero los más agotados; sin filtro, por nombre', () => {
    const out = sortRows(list, 'asc', true).map(r => r.name);
    expect(out).toEqual(['Gaseosa', 'Papas', 'Sal', 'Dulce', 'Arroz']);
    expect(sortRows(list, 'asc', false).map(r => r.name)).toEqual(['Arroz', 'Dulce', 'Gaseosa', 'Papas', 'Sal']);
    expect(sortRows(list, 'desc', false).map(r => r.name)[0]).toBe('Sal');
  });
  it('la búsqueda se combina con el filtro y encuentra por código sin mostrarlo', () => {
    expect(searchRows(list, 'DUL').map(r => r.name)).toEqual(['Dulce']);
    expect(searchRows(list, 'b4').map(r => r.name)).toEqual(['Arroz']);
    expect(searchRows(list, '  ')).toHaveLength(5);
  });
});

describe('textos de existencias', () => {
  it('unidades; singular con 1; nunca negativo', () => {
    expect(describeStock(rows([src(1, 'A', 12)])[0])).toEqual({ main: '12 unidades', boxes: null });
    expect(describeStock(rows([src(1, 'A', 1)])[0]).main).toBe('1 unidad');
    expect(describeStock(rows([src(1, 'A', -4)])[0]).main).toBe('0 unidades');
  });
  it('con presentación vendible: «3 cajas + 4 unidades» y «2 cajas» justas', () => {
    const list = rows([
      src(1, 'Galleta', 40, { barcode: 'U' }),
      src(2, 'Caja x12', 3, { barcode: 'C', units: 12, base_barcode: 'U' }),
      src(3, 'Media caja x6', 6, { barcode: 'M', units: 6, base_barcode: 'U' }),
    ]);
    expect(describeStock(list[0])).toEqual({ main: '40 unidades', boxes: '3 cajas + 4 unidades' });
    expect(describeStock({ ...list[0], stock: 24 }).boxes).toBe('2 cajas');
    expect(describeStock({ ...list[0], stock: 11 }).boxes).toBeNull();
    expect(describeStock(list[1])).toEqual({ main: '3 cajas', boxes: null });
    expect(list[1].packOf).toBe(12);
    expect(list[0].packOf).toBeNull();
  });
  it('una presentación sin base conocida es un producto normal', () => {
    expect(buildInventoryRows([src(1, 'X', 3, { units: 12, base_barcode: null })])[0].packOf).toBeNull();
  });
  it('splitBoxes', () => {
    expect(splitBoxes(40, 12)).toEqual({ boxes: 3, loose: 4 });
    expect(splitBoxes(-5, 12)).toEqual({ boxes: 0, loose: 0 });
    expect(splitBoxes(7, 1)).toEqual({ boxes: 0, loose: 7 });
  });
});

describe('formatQuantity: único punto de formato', () => {
  it('enteros hoy; fracciones listas para después', () => {
    expect(formatQuantity(12)).toBe('12');
    expect(formatQuantity(0)).toBe('0');
    expect(formatQuantity(-0)).toBe('0');
    expect(formatQuantity(0.5)).toBe('0,5');
    expect(formatQuantity(0.125)).toBe('0,125');
    expect(formatQuantity(Number.NaN)).toBe('0');
  });
});

describe('variantes reales', () => {
  it('título por atributo; nunca «Variante única»', () => {
    expect(variantTitle({ Sabor: 'fresa' }, 0)).toContain('fresa');
    expect(variantTitle({}, 1)).toBe('Opción 2');
    expect(variantTitle(null, 0)).not.toMatch(/única/i);
  });
  const multi: InventoryRow = {
    ...rows([src(9, 'Helado', 0)])[0], stock: 7, variants: [
      { id: 1, title: 'fresa', stock: 0, min: 5, price: 1 },
      { id: 2, title: 'vainilla', stock: 7, min: 5, price: 1 },
      { id: 3, title: 'mora', stock: 2, min: 5, price: 1 },
    ],
  };
  it('producto con varias: poco si alguna está baja; agotado solo si todas', () => {
    expect(rowState(multi)).toBe('low');
    expect(rowState({ ...multi, variants: multi.variants.map(v => ({ ...v, stock: 0 })) })).toBe('out_of_stock');
    expect(rowState({ ...multi, variants: multi.variants.map(v => ({ ...v, stock: 9 })) })).toBe('ok');
  });
  it('con filtro activo enseña solo las bajas o agotadas', () => {
    expect(visibleVariants(multi, 'low').map(v => v.title)).toEqual(['fresa', 'mora']);
    expect(visibleVariants(multi, '')).toHaveLength(3);
  });
});

describe('mensajes vacíos', () => {
  it('dicen qué pasa', () => {
    expect(emptyMessage('out_of_stock', false).title).toBe('No hay productos agotados');
    expect(emptyMessage('low', true).title).toContain('con esa búsqueda');
  });
});
