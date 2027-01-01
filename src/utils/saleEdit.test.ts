import { describe, expect, it } from 'vitest';
import type { SaleDetail } from '../types';
import { parseAgenda } from './agenda';
import {
  MAX_REVISIONS, blockedReason, buildEditedSale, diffSnapshots, editStatusLabel, parseSaleEditDecisions, snapshotOf, stockDelta,
} from './saleEdit';

const baseSale = (patch: Partial<SaleDetail> = {}): SaleDetail => ({
  id: 5, store_id: 'T1', customer_id: null, subtotal: 840000, tax: 0, discount: 0, total: 840000, status: 'completed',
  notes: null, courtesy_reason: null, cash_received: null, change_given: null, created_by: 'Ana',
  created_at: '2026-12-22T15:00:00.000Z', voided_at: null, void_reason: null, voided_by: null,
  items: [
    { id: 1, sale_id: 5, variant_id: 1, quantity: 2, unit_price: 420000, unit_cost: 0, discount: 0, tax: 0, subtotal: 840000 },
  ],
  payments: [{ id: 1, sale_id: 5, method: 'cash', amount: 840000 }],
  item_names: [{ item_id: 1, product_name: 'Gomitas', sku: null, attributes: {} }],
  ...patch,
});
const catalog = [
  { id: 1, name: 'Gomitas', price: 999, stock: 5 },
  { id: 2, name: 'Chocolatina', price: 100000, stock: 3 },
];
const ctx = { newCreditId: () => 'credit-new' };
const barcodes = { 1: 'B1', 2: 'B2' };

describe('buildEditedSale', () => {
  it('cambia cantidad conservando el precio de la línea (no usa el del catálogo)', () => {
    const { next, delta } = buildEditedSale(baseSale(), { items: [{ variant_id: 1, quantity: 4 }], reason: 'error' }, catalog, ctx);
    expect(next.items[0]).toMatchObject({ quantity: 4, unit_price: 420000, subtotal: 1680000 });
    expect(next.total).toBe(1680000);
    expect(next.payments).toEqual([{ id: 1, sale_id: 5, method: 'cash', amount: 1680000 }]);
    expect(delta).toEqual({ 1: 2 });
  });

  it('quitar una línea y añadir otra a precio de hoy: Δ por producto', () => {
    const sale = baseSale({
      subtotal: 1040000, total: 1040000,
      items: [
        { id: 1, sale_id: 5, variant_id: 1, quantity: 2, unit_price: 420000, unit_cost: 0, discount: 0, tax: 0, subtotal: 840000 },
        { id: 2, sale_id: 5, variant_id: 2, quantity: 1, unit_price: 200000, unit_cost: 0, discount: 0, tax: 0, subtotal: 200000 },
      ],
      payments: [{ id: 1, sale_id: 5, method: 'cash', amount: 1040000 }],
      item_names: [
        { item_id: 1, product_name: 'Gomitas', sku: null, attributes: {} },
        { item_id: 2, product_name: 'Chocolatina', sku: null, attributes: {} },
      ],
    });
    const quitar = buildEditedSale(sale, { items: [{ variant_id: 1, quantity: 2 }], reason: 'error' }, catalog, ctx);
    expect(quitar.delta).toEqual({ 2: -1 });
    expect(quitar.next.total).toBe(840000);
    const anadir = buildEditedSale(baseSale(), { items: [{ variant_id: 1, quantity: 2 }, { variant_id: 2, quantity: 2 }], reason: 'error' }, catalog, ctx);
    expect(anadir.next.items[1]).toMatchObject({ variant_id: 2, unit_price: 100000, quantity: 2 });
    expect(anadir.delta).toEqual({ 2: 2 });
    expect(anadir.next.item_names[1].product_name).toBe('Chocolatina');
  });

  it('no puede quitar todas las líneas ni editar una venta anulada ni pasar de 5 revisiones', () => {
    expect(() => buildEditedSale(baseSale(), { items: [], reason: 'error' }, catalog, ctx)).toThrow('al menos un producto');
    expect(() => buildEditedSale(baseSale({ status: 'cancelled' }), { items: [{ variant_id: 1, quantity: 1 }], reason: 'error' }, catalog, ctx)).toThrow('anulada');
    expect(blockedReason(baseSale({ revision: MAX_REVISIONS - 1 }))).toBeNull();
    expect(() => buildEditedSale(baseSale({ revision: MAX_REVISIONS }), { items: [{ variant_id: 1, quantity: 1 }], reason: 'error' }, catalog, ctx)).toThrow('máximo');
  });

  it('subir cantidad exige stock salvo confirmación; bajarla nunca', () => {
    const more = { items: [{ variant_id: 1, quantity: 9 }], reason: 'error' as const };
    expect(() => buildEditedSale(baseSale(), more, catalog, ctx)).toThrow('Stock insuficiente para Gomitas');
    expect(buildEditedSale(baseSale(), { ...more, allow_oversell: true }, catalog, ctx).delta).toEqual({ 1: 7 });
    expect(buildEditedSale(baseSale(), { items: [{ variant_id: 1, quantity: 7 }], reason: 'error' }, catalog, ctx).delta).toEqual({ 1: 5 });
    expect(buildEditedSale(baseSale(), { items: [{ variant_id: 1, quantity: 1 }], reason: 'error' }, catalog, ctx).delta).toEqual({ 1: -1 });
  });

  it('motivo obligatorio; «otro» exige nota', () => {
    const items = [{ variant_id: 1, quantity: 1 }];
    expect(() => buildEditedSale(baseSale(), { items, reason: '' as never }, catalog, ctx)).toThrow('motivo');
    expect(() => buildEditedSale(baseSale(), { items, reason: 'other' }, catalog, ctx)).toThrow('nota');
    expect(() => buildEditedSale(baseSale(), { items, reason: 'other', note: 'x' }, catalog, ctx)).not.toThrow();
  });

  it('tope por devoluciones: ninguna línea baja de lo devuelto', () => {
    const returned = new Map([[1, 2]]);
    expect(() => buildEditedSale(baseSale(), { items: [{ variant_id: 1, quantity: 1 }], reason: 'error' }, catalog, { ...ctx, returned }))
      .toThrow('por debajo de lo devuelto (2)');
    expect(() => buildEditedSale(baseSale(), { items: [{ variant_id: 2, quantity: 1 }], reason: 'error' }, catalog, { ...ctx, returned }))
      .toThrow('por debajo de lo devuelto');
    expect(buildEditedSale(baseSale(), { items: [{ variant_id: 1, quantity: 3 }], reason: 'error' }, catalog, { ...ctx, returned }).delta).toEqual({ 1: 1 });
  });

  it('pagado + fiado: debe sumar el total; fiado exige tienda; conserva el id del fiado', () => {
    const items = [{ variant_id: 1, quantity: 2 }];
    expect(() => buildEditedSale(baseSale(), { items, paid_amount: 100, credit: { amount: 100 }, reason: 'payment' }, catalog, ctx))
      .toThrow('sumar el total');
    expect(() => buildEditedSale(baseSale({ store_id: null }), { items, paid_amount: 40000, credit: { amount: 800000 }, reason: 'payment' }, catalog, ctx))
      .toThrow('tienda');
    const mixed = buildEditedSale(baseSale(), { items, paid_amount: 340000, credit: { amount: 500000, due_date: '2026-12-30' }, reason: 'payment' }, catalog, ctx);
    expect(mixed.next).toMatchObject({ payment_mode: 'mixed', paid_amount: 340000, credit: { id: 'credit-new', amount: 500000, due_date: '2026-12-30' } });
    const again = buildEditedSale(mixed.next, { items: [{ variant_id: 1, quantity: 1 }], reason: 'error' }, catalog, ctx);
    // 1 unidad = 420000: lo ya pagado (340000) se queda y lo que baja es el fiado.
    expect(again.next.credit).toMatchObject({ id: 'credit-new', amount: 80000 });
    expect(again.next.payments[0]).toMatchObject({ amount: 340000 });
    expect(again.next.payment_mode).toBe('mixed');
    const paidAll = buildEditedSale(mixed.next, { items, credit: null, reason: 'payment' }, catalog, ctx);
    expect(paidAll.next.credit).toBeUndefined();
    expect(paidAll.next.payments[0]).toMatchObject({ amount: 840000, method: 'cash' });
  });

  it('no cambia cliente/tienda ni fecha', () => {
    const { next } = buildEditedSale(baseSale(), { items: [{ variant_id: 1, quantity: 3 }], reason: 'error' }, catalog, ctx);
    expect(next).toMatchObject({ store_id: 'T1', customer_id: null, created_at: '2026-12-22T15:00:00.000Z', id: 5 });
  });
});

describe('diffSnapshots y stockDelta', () => {
  it('detecta líneas añadidas, quitadas y cambiadas y los importes', () => {
    const before = snapshotOf(baseSale(), barcodes);
    const { next } = buildEditedSale(baseSale(), { items: [{ variant_id: 1, quantity: 3 }, { variant_id: 2, quantity: 1 }], notes: 'hola', reason: 'error' }, catalog, ctx);
    const diff = diffSnapshots(before, snapshotOf(next, barcodes));
    expect(diff.lines.map(line => [line.barcode, line.kind, line.before, line.after])).toEqual([['B1', 'changed', 2, 3], ['B2', 'added', 0, 1]]);
    expect(diff.total).toEqual([840000, 1360000]);
    expect(diff.notes).toEqual([null, 'hola']);
    expect(diff.changed).toBe(true);
    const quitada = diffSnapshots(snapshotOf(next, barcodes), before);
    expect(quitada.lines.map(line => line.kind)).toEqual(['changed', 'removed']);
    expect(diffSnapshots(before, before)).toEqual({ lines: [], changed: false });
  });

  it('stockDelta suma líneas repetidas e ignora lo que no cambia', () => {
    expect(stockDelta([{ variant_id: 1, quantity: 2 }, { variant_id: 1, quantity: 1 }, { variant_id: 3, quantity: 4 }], [{ variant_id: 1, quantity: 3 }, { variant_id: 2, quantity: 1 }]))
      .toEqual({ 2: 1, 3: -4 });
  });
});

describe('decisiones del PC y etiquetas', () => {
  it('parseSaleEditDecisions omite lo dañado y los repetidos', () => {
    const good = { editId: 'e1', saleLocalId: 1, revision: 1, status: 'rejected', note: ' no  cuadra ', at: '2026-12-23T12:00:00Z' };
    expect(parseSaleEditDecisions([good, good, { ...good, editId: 'e2', status: 'x' }, { ...good, editId: 'e3', at: 'no' }, null, { ...good, editId: '', }]))
      .toEqual([{ editId: 'e1', saleLocalId: 1, revision: 1, status: 'rejected', at: '2026-12-23T12:00:00Z', note: 'no cuadra' }]);
    expect(parseSaleEditDecisions('x')).toEqual([]);
  });
  it('etiqueta de estado', () => {
    expect(editStatusLabel(undefined)).toBe('');
    expect(editStatusLabel({ sentExportId: null })).toBe('Pendiente de envío');
    expect(editStatusLabel({ sentExportId: 'inline' })).toBe('Pendiente de envío');
    expect(editStatusLabel({ sentExportId: 'exp-1' })).toBe('Edición sin respuesta del PC');
    expect(editStatusLabel({ sentExportId: 'exp-1', decision: 'rejected' })).toBe('Rechazada');
    expect(editStatusLabel({ sentExportId: 'exp-1', decision: 'en_revision' })).toBe('En revisión');
    expect(editStatusLabel({ sentExportId: 'exp-1', decision: 'applied' })).toBe('Aplicada');
  });
});

describe('agenda.json con saleEditDecisions', () => {
  const agenda = (extra: Record<string, unknown>) => JSON.stringify({
    version: 1, workerId: 'w1', role: 'seller', updatedAt: '2026-12-23T12:00:00Z', weeks: {}, ...extra,
  });
  it('las decisiones válidas pasan y una agenda sin ellas queda igual', () => {
    const decision = { editId: 'e1', saleLocalId: 3, revision: 1, status: 'applied', at: '2026-12-23T12:00:00Z' };
    expect(parseAgenda(agenda({ saleEditDecisions: [decision, { editId: 'x' }] })).agenda.saleEditDecisions).toEqual([decision]);
    expect('saleEditDecisions' in parseAgenda(agenda({})).agenda).toBe(false);
    expect('saleEditDecisions' in parseAgenda(agenda({ saleEditDecisions: 'mal' })).agenda).toBe(false);
  });
});
