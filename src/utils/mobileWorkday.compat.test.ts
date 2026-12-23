import { describe, expect, it } from 'vitest';
import type { SaleDetail } from '../types';
import type { SaleEditRecord } from '../types/workforce';
import { buildMobileWorkdays, stableVisitId, type MobileSale } from './mobileWorkday';
import { ALL_CAPABILITIES, NO_CAPABILITIES } from './pcCapabilities';
import type { ReturnReportRecord } from './returnReports';
import type { RouteStore } from './routeStores';
import type { VisitTiming } from './visitLog';

const worker = { id: 'w1', name: 'Andrés', role: 'Vendedor de ruta' };
const store = (id: string): RouteStore => ({ id, name: `Tienda ${id}`, address: 'Calle 1', municipality: 'Bogotá', coordinates: [4.6, -74.08] });
const sale = (id: number, createdAt: string, storeId: string, credit?: { amount: number }): MobileSale => ({
  sale: {
    id, store_id: storeId, customer_id: null, subtotal: 1000, tax: 0, discount: 0, total: 1000, status: 'completed',
    notes: null, courtesy_reason: null, cash_received: null, change_given: null, created_by: 'A', created_at: createdAt,
    voided_at: null, void_reason: null, voided_by: null,
    items: [{ id: 1, sale_id: id, variant_id: 7, quantity: 1, unit_price: 1000, unit_cost: 0, discount: 0, tax: 0, subtotal: 1000 }],
    payments: [{ id: 1, sale_id: id, method: 'cash', amount: credit ? 1000 - credit.amount : 1000 }],
    item_names: [{ item_id: 1, product_name: 'Gomitas', sku: null, attributes: {} }],
    ...(credit ? { credit: { id: `c${id}`, amount: credit.amount, due_date: null, note: null } } : {}),
  } as SaleDetail,
  barcodes: { 7: '7700000000043' },
});
const report = (reason: ReturnReportRecord['reason']): ReturnReportRecord => ({
  id: `6f1c0c3e-8a0e-4c47-9b57-2f3f3f7a1a1${reason === 'regret' ? '1' : '2'}`, workerId: 'w1', createdAt: '2026-12-22T16:00:00.000Z',
  reportDate: '2026-12-22', storeName: 'T', reason, items: [{ name: 'A', quantity: 1 }], saleLocalId: 5, saleInvoice: 'F-5',
  saleCreatedAt: '2026-12-22T15:00:00.000Z', saleTotal: 1000, sentExportId: null,
});
const edit: SaleEditRecord = {
  id: 'e1', saleId: 3, workerId: 'w1', revision: 1, editedAt: '2026-12-22T17:00:00.000Z', reason: 'error', previous: { total: 1000, discount: 0, notes: null, paid: 1000, credit: 0, items: [] },
  stockDelta: {}, current: { sale: { observations: null, subtotal: 1, discount: 0, tax: 0, total: 1, items: [], payments: [] }, credit: null }, sentExportId: null,
};
const base = { worker, reports: [], stores: [store('a'), store('b')] };
const NOW1 = new Date('2026-12-22T21:00:00Z');
const NOW2 = new Date('2026-12-22T21:07:13Z');
const day = '2026-12-22T15:00:00.000Z';

describe('capacidades en el armado de la jornada', () => {
  const input = {
    ...base, now: NOW1,
    sales: [sale(1, day, 'a'), sale(2, '2026-12-22T15:30:00.000Z', 'b', { amount: 400 })],
    returnReports: [report('regret'), report('damaged')], saleEdits: [edit],
  };

  it('PC sin capabilities (todo apagado): nada de fiado, ediciones ni regret; atribución fuera; lo demás viaja', () => {
    for (const capabilities of [undefined, NO_CAPABILITIES]) {
      const days = buildMobileWorkdays({ ...input, capabilities });
      const all = days.flatMap(d => d.sales);
      expect(all.map(s => s.local_id)).toEqual([1]);
      expect(days.some(d => 'creditSales' in d || 'saleEdits' in d)).toBe(false);
      const reports = days.flatMap(d => d.returnReports ?? []);
      expect(reports).toHaveLength(1);
      expect(reports[0]).toMatchObject({ reason: 'damaged' });
      for (const key of ['kind', 'saleLocalId', 'saleInvoice', 'saleCreatedAt', 'saleTotal']) expect(reports[0]).not.toHaveProperty(key);
      // La tienda de la venta fiada retenida no genera visita.
      expect(days.flatMap(d => d.visits.map(v => v.customer_key))).toEqual(['TDA:a']);
    }
  });

  it('con todas: viaja todo, atribución incluida', () => {
    const days = buildMobileWorkdays({ ...input, capabilities: ALL_CAPABILITIES });
    const [d] = days;
    expect(d.sales.map(s => s.local_id)).toEqual([2, 1].sort((x, y) => d.sales.findIndex(s => s.local_id === x) - d.sales.findIndex(s => s.local_id === y)));
    expect(d.creditSales).toHaveLength(1);
    expect(d.saleEdits).toHaveLength(1);
    expect(d.returnReports).toHaveLength(2);
    expect(d.returnReports!.find(r => r.reason === 'regret')).toMatchObject({ kind: 'regret', saleLocalId: 5, saleTotal: 1000 });
  });

  it('con algunas: solo fiados → fiado sí, ediciones no; solo regret → regret sí pero sin atribución', () => {
    const onlyCredit = buildMobileWorkdays({ ...input, capabilities: { ...NO_CAPABILITIES, fiados: true } });
    expect(onlyCredit[0].creditSales).toHaveLength(1);
    expect('saleEdits' in onlyCredit[0]).toBe(false);
    expect(onlyCredit[0].returnReports).toHaveLength(1);
    const onlyRegret = buildMobileWorkdays({ ...input, capabilities: { ...NO_CAPABILITIES, regret: true } });
    const regret = onlyRegret[0].returnReports!.find(r => r.reason === 'regret')!;
    expect(regret.kind).toBe('regret');
    expect(regret.saleLocalId).toBeUndefined();
  });

  it('solo hay fiado y nada más: no se genera jornada (todo queda pendiente en el celular)', () => {
    expect(buildMobileWorkdays({ ...base, now: NOW1, sales: [sale(2, day, 'b', { amount: 400 })] })).toEqual([]);
  });
});

describe('H-06: visit_id estable', () => {
  const timing = (storeId: string, arrivedAt: string): VisitTiming => ({ storeId, arrivedAt, departedAt: null, outcome: 'invoiced' as never, noSaleReason: null, sent: false });
  const build = (now: Date, extra = {}) => buildMobileWorkdays({
    ...base, now, sales: [sale(1, '2026-12-22T15:20:00.000Z', 'a')], timings: [timing('a', '2026-12-22T15:10:00.000Z')], ...extra,
  })[0];

  it('dos jornadas del mismo día con la misma visita → mismo visit_id (aunque cambie el cierre)', () => {
    const first = build(NOW1);
    const second = build(NOW2);
    expect(first.shift.id).not.toBe(second.shift.id);
    expect(first.visits[0].id).toBe(second.visits[0].id);
    expect(first.sales[0].visit_id).toBe(first.visits[0].id);
    expect(first.visits[0].id).toMatch(/^visit-[0-9a-f]{16}$/);
  });
  it('otra llegada, otra tienda, otro día u otro vendedor → otro id', () => {
    const ids = new Set([
      stableVisitId('w1', '2026-12-22', 'a', '2026-12-22T10:10:00-05:00'),
      stableVisitId('w1', '2026-12-22', 'a', '2026-12-22T11:10:00-05:00'),
      stableVisitId('w1', '2026-12-22', 'b', '2026-12-22T10:10:00-05:00'),
      stableVisitId('w1', '2026-12-23', 'a', '2026-12-22T10:10:00-05:00'),
      stableVisitId('w2', '2026-12-22', 'a', '2026-12-22T10:10:00-05:00'),
    ]);
    expect(ids.size).toBe(5);
  });
});
