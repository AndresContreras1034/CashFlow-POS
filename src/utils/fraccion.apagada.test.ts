// F-10: con la capacidad `fractionalSales` apagada (el PC de hoy) o una variante no fraccionable, el comportamiento es
// IDÉNTICO al de antes: lo entero viaja igual (byte a byte), y lo fraccionario no viaja ni se permite.
import { describe, expect, it } from 'vitest';
import type { SaleDetail } from '../types';
import type { SaleEditRecord } from '../types/workforce';
import { parseAdvance, peerSold, peerSoldMilli, type Advance } from './advances';
import { addMilliToCart, computeCheckout, lineGross, lineNet, setLineText, type CartLine } from './cart';
import { buildMobileWorkdays, type MobileSale } from './mobileWorkday';
import { oversellQuestion } from './oversell';
import { ALL_CAPABILITIES, NO_CAPABILITIES, type PcCapabilities } from './pcCapabilities';
import type { ReturnReportRecord } from './returnReports';
import { toExportReport } from './returnReports';
import { buildEditedSale, diffSnapshots, snapshotOf } from './saleEdit';

const ON: PcCapabilities = { ...ALL_CAPABILITIES, fractionalSales: true };

const sale = (id: number, items: Partial<SaleDetail['items'][number]>[], extra: Partial<SaleDetail> = {}): MobileSale => {
  const full = items.map((item, index) => ({
    id: index + 1, sale_id: id, variant_id: 7, quantity: 1, unit_price: 1000, unit_cost: 0, discount: 0, tax: 0, subtotal: 1000, ...item,
  }));
  const total = full.reduce((sum, item) => sum + item.subtotal, 0);
  return {
    sale: {
      id, store_id: 'a', customer_id: null, subtotal: total, tax: 0, discount: 0, total, status: 'completed', notes: null,
      courtesy_reason: null, cash_received: null, change_given: null, created_by: 'Andrés', created_at: '2026-12-22T15:00:00.000Z',
      voided_at: null, void_reason: null, voided_by: null, items: full,
      payments: [{ id: 1, sale_id: id, method: 'cash', amount: total }],
      item_names: full.map(item => ({ item_id: item.id, product_name: 'Queso', sku: null, attributes: {} })),
      ...extra,
    } as SaleDetail,
    barcodes: { 7: 'A', 8: 'B' },
  };
};
const frac = { quantity: 1, qty_milli: 500, unit_price: 333300, subtotal: 166700 };
const input = (sales: MobileSale[], capabilities: PcCapabilities, extra: Record<string, unknown> = {}) => ({
  worker: { id: 'w1', name: 'Andrés', role: 'Vendedor de ruta' }, sales, reports: [],
  stores: [{ id: 'a', name: 'Tienda a', address: 'Calle 1', municipality: 'Bogotá', coordinates: [4.6, -74.08] as [number, number] }],
  now: new Date('2026-12-23T20:00:00.000Z'), capabilities, ...extra,
});

describe('capacidad fractionalSales apagada: lo entero viaja igual', () => {
  it('una jornada solo con enteros es idéntica con la capacidad apagada o encendida (y no lleva campos nuevos)', () => {
    const sales = [sale(1, [{}, { variant_id: 8, quantity: 3, unit_price: 500, subtotal: 1500 }]), sale(2, [{ quantity: 2, subtotal: 2000 }])];
    const off = buildMobileWorkdays(input(sales, ALL_CAPABILITIES));
    const on = buildMobileWorkdays(input(sales, ON));
    expect(JSON.stringify(on)).toBe(JSON.stringify(off));
    const text = JSON.stringify(off);
    expect(text).not.toContain('quantity_milli');
    expect(text).not.toContain('qty_milli');
    expect(off[0].sales[0].items[0]).toEqual({
      barcode: 'A', name: 'Queso', quantity: 1, unit_price: 1000, discount: 0, tax: 0, subtotal: 1000,
    });
    expect(Object.keys(off[0].sales[0].items[0])).toEqual(['barcode', 'name', 'quantity', 'unit_price', 'discount', 'tax', 'subtotal']);
  });

  it('una venta fraccionaria NO viaja sin la capacidad (queda pendiente) y sale con centinela cuando se enciende', () => {
    const sales = [sale(1, [{}]), sale(2, [frac])];
    const off = buildMobileWorkdays(input(sales, ALL_CAPABILITIES));
    expect(off.flatMap(w => w.sales.map(s => s.local_id))).toEqual([1]);
    expect(JSON.stringify(off)).not.toContain('quantity_milli');
    const none = buildMobileWorkdays(input([sale(2, [frac])], NO_CAPABILITIES));
    expect(none).toEqual([]); // ni siquiera una jornada vacía: nada que enviar
    const on = buildMobileWorkdays(input(sales, ON));
    const item = on[0].sales.find(s => s.local_id === 2)!.items[0];
    expect(item).toEqual({
      barcode: 'A', name: 'Queso', quantity: 0, quantity_milli: 500, unit_price: 333300, discount: 0, tax: 0, subtotal: 166700,
    });
    // Subtotal de la venta = Σ bruto de línea ya redondeado; sin recalcular precio × cantidad.
    expect(on[0].sales.find(s => s.local_id === 2)!.subtotal).toBe(166700);
  });

  it('el abono de un fiado fraccionario retenido también se retiene (nunca llega antes que su fiado)', () => {
    const fiado = sale(2, [frac], { credit: { id: 'cr-1', amount: 166700, due_date: null, note: null }, payments: [] });
    const payment = {
      id: 'p1', creditId: 'cr-1', saleId: 2, workerId: 'w1', amount: 100, method: 'cash' as const,
      paidAt: '2026-12-22T16:00:00.000Z', createdAt: '2026-12-22T16:00:00.000Z', sentExportId: null,
    };
    const off = buildMobileWorkdays(input([fiado], ALL_CAPABILITIES, { creditPayments: [payment] }));
    expect(JSON.stringify(off)).not.toContain('"p1"');
    const on = buildMobileWorkdays(input([fiado], ON, { creditPayments: [payment] }));
    expect(on[0].creditSales).toHaveLength(1);
    expect(on[0].creditPayments).toHaveLength(1);
  });

  const editRecord = (revision: number, fractional: boolean): SaleEditRecord => {
    const items = [{ barcode: 'A', name: 'Queso', ...(fractional ? { quantity: 0, quantity_milli: 500 } : { quantity: 1 }), unit_price: 1000, discount: 0 }];
    return {
      id: `e${revision}`, saleId: 1, workerId: 'w1', revision, editedAt: '2026-12-22T18:00:00.000Z', reason: 'error',
      previous: { total: 1000, discount: 0, notes: null, paid: 1000, credit: 0, items },
      current: { sale: { observations: null, subtotal: 1000, discount: 0, tax: 0, total: 1000, items: items.map(i => ({ ...i, tax: 0, subtotal: 1000 })), payments: [] }, credit: null },
      stockDelta: {}, sentExportId: null,
    };
  };

  it('una edición fraccionaria se retiene sin la capacidad y frena las posteriores de esa venta', () => {
    const edits = [editRecord(1, true), editRecord(2, false)];
    const off = buildMobileWorkdays(input([], ALL_CAPABILITIES, { saleEdits: edits }));
    expect(off).toEqual([]);
    const on = buildMobileWorkdays(input([], ON, { saleEdits: edits }));
    expect(on[0].saleEdits!.map(e => e.revision)).toEqual([1, 2]);
    // Solo enteras: viajan igual con la capacidad apagada.
    const ints = buildMobileWorkdays(input([], ALL_CAPABILITIES, { saleEdits: [editRecord(1, false)] }));
    expect(ints[0].saleEdits).toHaveLength(1);
  });

  it('un informe de devolución fraccionario se retiene sin la capacidad; uno entero sale igual', () => {
    const report = (milli?: number): ReturnReportRecord => ({
      id: 'r1', createdAt: '2026-12-22T17:00:00.000Z', reportDate: '2026-12-22', storeId: 'a', storeName: 'Tienda a', reason: 'damaged',
      items: [{ productId: 'A', name: 'Queso', quantity: 1, ...(milli ? { quantity_milli: milli } : {}) }],
      workerId: 'w1', sentExportId: null,
    });
    expect(buildMobileWorkdays(input([], ALL_CAPABILITIES, { returnReports: [report(500)] }))).toEqual([]);
    const ints = buildMobileWorkdays(input([], ALL_CAPABILITIES, { returnReports: [report()] }));
    expect(ints[0].returnReports![0].items).toEqual([{ productId: 'A', name: 'Queso', quantity: 1 }]);
    const on = buildMobileWorkdays(input([], ON, { returnReports: [report(500)] }));
    expect(on[0].returnReports![0].items).toEqual([{ productId: 'A', name: 'Queso', quantity: 0, quantity_milli: 500 }]);
    expect(toExportReport(report()).items).toEqual([{ productId: 'A', name: 'Queso', quantity: 1 }]);
  });
});

describe('carrito: lo entero no cambia', () => {
  const base: CartLine = { variant_id: 7, product_name: 'Queso', attributes: {}, unit_price: 333, quantity: 2, discount: 0, stock: 5 };
  it('precio × cantidad exacto, sin redondeo, aunque el precio no sea múltiplo del paso (caso I)', () => {
    expect(lineGross(base)).toBe(666);
    expect(lineNet({ ...base, discount: 6 })).toBe(660);
    expect(computeCheckout({ lines: [base], payments: [], isCourtesyFlag: false, cashReceived: null })).toMatchObject({
      subtotal: 666, total: 666, oversold: false,
    });
    expect(computeCheckout({ lines: [{ ...base, quantity: 6 }], payments: [], isCourtesyFlag: false, cashReceived: null }).oversold).toBe(true);
  });
  it('una variante no fraccionable rechaza «0,5» con el mensaje de enteras y deja la línea como estaba', () => {
    expect(setLineText(base, '0,5')).toEqual({ error: 'solo_enteros' });
    expect(setLineText(base, '3')).toEqual({ line: { ...base, quantity: 3 } });
    expect(Object.keys((setLineText(base, '3') as { line: CartLine }).line)).not.toContain('qty_milli');
  });
  it('sumar enteros al carrito deja líneas enteras', () => {
    const cart = addMilliToCart(addMilliToCart([], base, 1000), base, 1000);
    expect(cart).toHaveLength(1);
    expect(cart[0].quantity).toBe(2);
    expect('qty_milli' in cart[0]).toBe(false);
  });
  it('el aviso de sobreventa conserva su texto con enteros', () => {
    expect(oversellQuestion([{ variant_id: 1, product_name: 'Gomitas', quantity: 3, stock: 2 }, { variant_id: 1, product_name: 'Gomitas', quantity: 1, stock: 2 }]))
      .toBe('Gomitas: el sistema dice 2, ¿vender 4?');
    expect(oversellQuestion([{ variant_id: 1, product_name: 'Gomitas', quantity: 2, stock: 2 }])).toBeNull();
    expect(oversellQuestion([{ variant_id: 1, product_name: 'Gomitas', quantity: 1, stock: -3 }])).toBe('Gomitas: el sistema dice -3, ¿vender 1?');
  });
});

describe('edición y avances: lo entero no cambia', () => {
  const original = sale(1, [{ quantity: 3, subtotal: 3000 }]).sale;
  it('Δ de stock en unidades enteras idéntico, y su milli es ×1000', () => {
    const built = buildEditedSale(original, { items: [{ variant_id: 7, quantity: 5 }], reason: 'error' },
      [{ id: 7, name: 'Queso', price: 1000, stock: 10 }], { newCreditId: () => 'c' });
    expect(built.delta).toEqual({ 7: 2 });
    expect(built.deltaMilli).toEqual({ 7: 2000 });
    expect(built.next.items[0]).toMatchObject({ quantity: 5, subtotal: 5000 });
    expect('qty_milli' in built.next.items[0]).toBe(false);
    expect(built.next.total).toBe(5000);
  });
  it('una fracción nueva sin la capacidad o sin la casilla «Caja» se rechaza con mensaje claro', () => {
    const fractional = { items: [{ variant_id: 7, quantity: 1, qty_milli: 500 }], reason: 'error' as const };
    const catalog = { id: 7, name: 'Queso', price: 1000, stock: 10 };
    expect(() => buildEditedSale(original, fractional, [{ ...catalog, fractional: true }], { newCreditId: () => 'c' }))
      .toThrow('El PC aún no admite fracciones: actualiza el PC.');
    expect(() => buildEditedSale(original, fractional, [catalog], { allowFractional: true, newCreditId: () => 'c' }))
      .toThrow('Este producto se vende por unidades enteras.');
    const ok = buildEditedSale(original, fractional, [{ ...catalog, fractional: true }], { allowFractional: true, newCreditId: () => 'c' });
    expect(ok.deltaMilli).toEqual({ 7: -2500 });
    expect(ok.next.total).toBe(500);
  });
  it('el antes→ahora entero sigue igual y el fraccionario se lee exacto', () => {
    const before = snapshotOf(original, { 7: 'A' });
    const after = { ...before, items: [{ ...before.items[0], quantity: 5 }] };
    expect(diffSnapshots(before, after).lines).toEqual([{ barcode: 'A', name: 'Queso', kind: 'changed', before: 3, after: 5 }]);
    const half = { ...before, items: [{ ...before.items[0], quantity: 0, quantity_milli: 500 }] };
    expect(diffSnapshots(before, half).lines[0]).toMatchObject({ before: 3, after: 0.5 });
  });
  it('un avance de otro celular: lo entero suma igual; la fracción trae techo y milli', () => {
    const advance = (items: { barcode: string; quantity: number; quantity_milli?: number }[]): Advance => ({
      format: 'cashflow-advance', format_version: 1, worker_id: 'w2', generated_at: new Date().toISOString(),
      sales: [{ key: 'local-1', shift_id: null, items }],
    });
    const none = { applied: new Set<string>(), partial: new Set<string>(), unapplied: new Set<string>() };
    expect(peerSold([advance([{ barcode: 'A', quantity: 3 }])], none).get('A')).toBe(3);
    expect(peerSoldMilli([advance([{ barcode: 'A', quantity: 3 }])], none).get('A')).toBe(3000);
    expect(peerSoldMilli([advance([{ barcode: 'A', quantity: 1, quantity_milli: 500 }])], none).get('A')).toBe(500);
    expect(() => parseAdvance(JSON.stringify(advance([{ barcode: 'A', quantity: 1, quantity_milli: 0 }])))).toThrow();
    expect(() => parseAdvance(JSON.stringify(advance([{ barcode: 'A', quantity: 1, quantity_milli: 1.5 }])))).toThrow();
    expect(parseAdvance(JSON.stringify(advance([{ barcode: 'A', quantity: 1, quantity_milli: 500 }])))).toBeTruthy();
  });
});
