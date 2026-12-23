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
