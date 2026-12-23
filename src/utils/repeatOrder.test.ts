import { describe, expect, it } from 'vitest';
import { buildRepeatLines, findLastSaleIdOfStore, REPEAT_MAX_PAGES } from './repeatOrder';
import type { SaleDetail, VariantWithProduct } from '../types';

const variant = (id: number, price: number, stock: number, extra: Partial<VariantWithProduct> = {}): VariantWithProduct => ({
  id, product_id: id, attributes: {}, price, cost: 0, stock, stock_min: 0, allow_negative: false, is_active: true,
  created_at: '', updated_at: '', product_name: `Producto ${id}`, category_id: 1, category_name: 'c', ...extra,
});
const item = (id: number, variantId: number, quantity: number, unitPrice: number, discount = 0) =>
  ({ id, sale_id: 1, variant_id: variantId, quantity, unit_price: unitPrice, unit_cost: null, discount, tax: 0, subtotal: quantity * unitPrice - discount });
const sale = (items: ReturnType<typeof item>[]): SaleDetail => ({
  id: 1, store_id: 'T1', status: 'completed', items, payments: [],
  item_names: items.map(i => ({ item_id: i.id, product_name: `Viejo ${i.variant_id}`, sku: null, attributes: {} })),
} as unknown as SaleDetail);

describe('repetir último pedido: líneas', () => {
  it('copia cantidades y toma el precio y stock actuales, sin descuentos', () => {
    const { lines, notes } = buildRepeatLines(sale([item(1, 10, 3, 1000, 200), item(2, 20, 2, 500)]), [variant(10, 1000, 9), variant(20, 500, 2)]);
    expect(lines.map(l => [l.variant_id, l.quantity, l.unit_price, l.discount, l.stock])).toEqual([[10, 3, 1000, 0, 9], [20, 2, 500, 0, 2]]);
    expect(notes).toEqual(['Los descuentos del pedido anterior no se repiten.']);
  });
  it('avisa el cambio de precio con antes → ahora y usa el actual', () => {
    const { lines, notes } = buildRepeatLines(sale([item(1, 10, 1, 1000)]), [variant(10, 1250, 5)]);
    expect(lines[0].unit_price).toBe(1250);
    expect(notes[0]).toMatch(/Producto 10: cambió el precio .*→/);
  });
  it('baja la cantidad al stock, omite agotados y productos que ya no existen o están inactivos', () => {
    const { lines, notes } = buildRepeatLines(
      sale([item(1, 10, 5, 100), item(2, 20, 2, 100), item(3, 30, 1, 100), item(4, 40, 1, 100)]),
      [variant(10, 100, 3), variant(20, 100, 0), variant(40, 100, 9, { is_active: false })],
    );
    expect(lines.map(l => [l.variant_id, l.quantity])).toEqual([[10, 3]]);
    expect(notes).toHaveLength(4);
    expect(notes.join('|')).toMatch(/solo hay 3/);
    expect(notes.join('|')).toMatch(/Producto 20: no hay en inventario/);
    expect(notes.join('|')).toMatch(/Viejo 30: ya no se vende/);
    expect(notes.join('|')).toMatch(/Producto 40: ya no se vende/);
  });
  it('con allow_negative no limita por stock', () => {
    const { lines } = buildRepeatLines(sale([item(1, 10, 5, 100)]), [variant(10, 100, 1, { allow_negative: true })]);
    expect(lines[0].quantity).toBe(5);
  });
  it('cantidades no enteras no se repiten; renglones del mismo producto se suman', () => {
    expect(buildRepeatLines(sale([item(1, 10, 0.5, 100)]), [variant(10, 100, 9)]).lines).toEqual([]);
    expect(buildRepeatLines(sale([item(1, 10, 2, 100), item(2, 10, 3, 100)]), [variant(10, 100, 9)]).lines[0].quantity).toBe(5);
  });
});

describe('repetir último pedido: búsqueda de la última venta', () => {
  const pager = (pages: { id: number; store_id: string }[][]) => async (page: number) => ({ data: pages[page - 1] ?? [], total_pages: pages.length });
  it('devuelve la más reciente del negocio, aunque esté en otra página', async () => {
    const pages = [[{ id: 9, store_id: 'T2' }], [{ id: 8, store_id: 'T1' }, { id: 7, store_id: 'T1' }]];
    expect(await findLastSaleIdOfStore(pager(pages), 'T1')).toBe(8);
  });
  it('null si el negocio no tiene ventas', async () => {
    expect(await findLastSaleIdOfStore(pager([[{ id: 1, store_id: 'T2' }]]), 'T1')).toBeNull();
  });
  it('no recorre más de las páginas permitidas', async () => {
    let calls = 0;
    const endless = async () => { calls += 1; return { data: [{ id: calls, store_id: 'X' }], total_pages: 999 }; };
    expect(await findLastSaleIdOfStore(endless, 'T1')).toBeNull();
    expect(calls).toBe(REPEAT_MAX_PAGES);
  });
});

describe('repetir último pedido: cantidades fraccionarias (F-11)', () => {
  const fracItem = (id: number, variantId: number, milli: number, unitPrice: number) =>
    ({ ...item(id, variantId, Math.ceil(milli / 1000), unitPrice), qty_milli: milli });
  const caja = (id: number, price: number, stockMilli: number, extra: Partial<VariantWithProduct> = {}) =>
    variant(id, price, Math.floor(stockMilli / 1000), { fractional: true, stock_milli: stockMilli, ...extra });

  it('con la capacidad del PC y una variante «Caja» repite 0,5 como fracción exacta', () => {
    const { lines, notes } = buildRepeatLines(sale([fracItem(1, 10, 500, 333300)]), [caja(10, 333300, 2500)], { fractionalOn: true });
    expect(notes).toEqual([]);
    expect(lines).toEqual([expect.objectContaining({ variant_id: 10, quantity: 1, qty_milli: 500, fractional: true, stock_milli: 2500 })]);
  });
  it('sin la capacidad omite la fracción con aviso (nunca la redondea) y lo entero sigue igual', () => {
    const result = buildRepeatLines(sale([fracItem(1, 10, 500, 333300), item(2, 20, 2, 500)]), [caja(10, 333300, 2500), variant(20, 500, 9)]);
    expect(result.lines.map(l => l.variant_id)).toEqual([20]);
    expect(result.notes).toEqual(['Producto 10: la cantidad anterior era 0,5 y el PC aún no admite fracciones; agrégalo a mano.']);
  });
  it('si la variante ya no es «Caja» lo avisa y no la agrega', () => {
    const result = buildRepeatLines(sale([fracItem(1, 10, 250, 1000)]), [variant(10, 1000, 5)], { fractionalOn: true });
    expect(result.lines).toEqual([]);
    expect(result.notes[0]).toContain('la cantidad anterior era 0,25 y ahora se vende por unidades enteras');
  });
  it('baja a lo que hay en milésimas y avisa con decimales', () => {
    const { lines, notes } = buildRepeatLines(sale([fracItem(1, 10, 3000, 1000)]), [caja(10, 1000, 2500)], { fractionalOn: true });
    expect(lines[0]).toMatchObject({ quantity: 3, qty_milli: 2500 });
    expect(notes).toEqual(['Producto 10: pediste 3 y solo hay 2,5; se agregó 2,5.']);
  });
  it('una línea entera de una «Caja» se repite entera; con la capacidad apagada no lleva marcas de fracción', () => {
    const on = buildRepeatLines(sale([item(1, 10, 2, 1000)]), [caja(10, 1000, 2500)], { fractionalOn: true });
    expect(on.lines[0]).toMatchObject({ quantity: 2, fractional: true });
    expect(on.lines[0].qty_milli).toBeUndefined();
    const off = buildRepeatLines(sale([item(1, 10, 2, 1000)]), [caja(10, 1000, 2500)]);
    expect(off.lines[0]).toEqual({ variant_id: 10, product_name: 'Producto 10', attributes: {}, unit_price: 1000, quantity: 2, discount: 0, stock: 2 });
  });
  it('dos renglones fraccionarios del mismo producto se suman en milésimas (0,5 + 0,5 = 1)', () => {
    const { lines } = buildRepeatLines(sale([fracItem(1, 10, 500, 333300), fracItem(2, 10, 500, 333300)]), [caja(10, 333300, 5000)], { fractionalOn: true });
    expect(lines[0].quantity).toBe(1);
    expect(lines[0].qty_milli).toBeUndefined();
  });
});
