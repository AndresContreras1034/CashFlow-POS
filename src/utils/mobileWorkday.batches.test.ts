/** R-14: un día de más de 150 ventas sale en varios lotes, cada uno una jornada válida e idempotente. */
import { describe, expect, it } from 'vitest';
import type { SaleDetail } from '../types';
import { EXPORT_ID_PATTERN } from './relayClient';
import { validateWorkday } from './workday';
import { ALL_CAPABILITIES } from './pcCapabilities';
import { buildMobileWorkdays, MAX_SALES_PER_WORKDAY, splitSalesInBatches, type MobileSale } from './mobileWorkday';
import type { RouteStore } from './routeStores';
import type { WorkerStoreReport } from './workerStoreReports';
import type { CreditPaymentRecord } from './credits';

const sale = (id: number, createdAt: string, storeId: string | null, credit?: { id: string; amount: number }): MobileSale => ({
  sale: {
    id, store_id: storeId, customer_id: null, subtotal: 1000, tax: 0, discount: 100, total: 900,
    status: 'completed', notes: null, courtesy_reason: null, cash_received: null, change_given: null,
    created_by: 'Ana', created_at: createdAt, voided_at: null, void_reason: null, voided_by: null,
    items: [{ id: 1, sale_id: id, variant_id: 7, quantity: 1, unit_price: 1000, unit_cost: 0, discount: 100, tax: 0, subtotal: 900 }],
    payments: [{ id: 1, sale_id: id, method: 'cash', amount: 900 }],
    item_names: [{ item_id: 1, product_name: 'Gomitas', sku: null, attributes: {} }],
    ...(credit ? { credit: { id: credit.id, amount: credit.amount } } : {}),
  } as unknown as SaleDetail,
  barcodes: { 7: '7700000000043' },
});
const store = (id: string): RouteStore => ({ id, name: `Tienda ${id}`, address: 'Calle 1', municipality: 'Bogotá', coordinates: [4.6, -74.08] });
const worker = { id: 'w1', name: 'Ana', role: 'Vendedor de ruta' };
const now = new Date('2026-12-23T20:00:00.000Z');

/** `count` ventas del mismo día, una cada minuto, alternando 3 tiendas; ids en desorden a propósito. */
const many = (count: number): MobileSale[] => Array.from({ length: count }, (_, index) => {
  const minute = String(Math.floor(index / 60) + 14).padStart(2, '0');
  const second = String(index % 60).padStart(2, '0');
  return sale(index + 1, `2026-12-22T${minute}:${second}:00.000Z`, ['a', 'b', 'c'][index % 3]);
}).reverse();

describe('partir un día grande en lotes', () => {
  it('hasta 150 ventas: una sola jornada, sin sufijo ni reorden', () => {
    const input = many(MAX_SALES_PER_WORKDAY);
    expect(splitSalesInBatches(input)).toEqual([input]);
    const days = buildMobileWorkdays({ worker, sales: input, reports: [], stores: [store('a'), store('b'), store('c')], now });
    expect(days).toHaveLength(1);
    expect(days[0].shift.id).toBe('shift-w1-20261222-20261223150000');
  });

  it('400 ventas: 3 lotes (150/150/100), cada venta una sola vez, ids válidos y distintos, del más viejo al más nuevo', () => {
    const days = buildMobileWorkdays({ worker, sales: many(400), reports: [], stores: [store('a'), store('b'), store('c')], now });
    expect(days.map(day => day.sales.length)).toEqual([150, 150, 100]);
    const exportIds = days.map(day => day.export_id);
    expect(new Set(exportIds).size).toBe(3);
    for (const id of exportIds) expect(EXPORT_ID_PATTERN.test(id)).toBe(true);
    expect(new Set(days.map(day => day.shift.id)).size).toBe(3);
    const localIds = days.flatMap(day => day.sales.map(item => item.local_id as number));
    expect(new Set(localIds).size).toBe(400);
    expect(localIds).toEqual([...localIds].sort((a, b) => a - b)); // 1 = la más vieja
    const saleIds = days.flatMap(day => day.sales.map(item => item.id));
    expect(new Set(saleIds).size).toBe(400);
    for (const day of days) {
      expect(day.summary?.sales_count).toBe(day.sales.length);
      expect(day.summary?.sales_total).toBe(day.sales.length * 900);
      expect(Date.parse(day.shift.closed_at)).toBeGreaterThan(Date.parse(day.shift.opened_at));
      // Cada venta apunta a una visita que viaja en su mismo lote.
      const visitIds = new Set(day.visits.map(visit => visit.id));
      for (const item of day.sales) expect(visitIds.has(item.visit_id as string)).toBe(true);
      expect(day.visits.map(visit => visit.sequence)).toEqual(day.visits.map((_, index) => index + 1));
    }
  });

  it('la misma llegada lleva el mismo id de visita en cada lote (el PC no la duplica)', () => {
    const days = buildMobileWorkdays({ worker, sales: many(400), reports: [], stores: [store('a'), store('b'), store('c')], now });
    const byStore = new Map<string, Set<string>>();
    for (const day of days) for (const visit of day.visits) {
      const key = visit.customer_key as string;
      byStore.set(key, (byStore.get(key) ?? new Set()).add(`${visit.id}|${visit.arrived_at}`));
    }
    expect([...byStore.values()].map(set => set.size)).toEqual([1, 1, 1]);
  });

  it('es determinista: repetir la construcción da exactamente los mismos lotes (reenviar no duplica)', () => {
    const run = () => buildMobileWorkdays({ worker, sales: many(320), reports: [], stores: [store('a'), store('b'), store('c')], now });
    expect(run()).toEqual(run());
  });

  it('lo que no es venta (informes, devoluciones, entregas, ediciones) viaja en el último lote, nunca antes que las ventas', () => {
    const report: WorkerStoreReport = {
      worker_id: 'w1', store_id: 'z', report_date: '2026-12-22', outcome: 'closed', no_sale_reason: null,
      sales_total: 0, notes: 'cerrada', submitted_at: '2026-12-22T16:00:00.000Z',
    };
    const days = buildMobileWorkdays({
      worker, sales: many(310), reports: [report], stores: [store('a'), store('b'), store('c'), store('z')], now,
      deliveryResults: [{ id: 'd1', saleId: 'PC-9', status: 'delivered', at: '2026-12-22T20:00:00.000Z', workerId: 'w1', entryDay: '2026-12-22', sentExportId: null }],
      saleEdits: [{
        id: 'e1', saleId: 3, workerId: 'w1', revision: 1, editedAt: '2026-12-22T21:00:00.000Z', reason: 'price_error',
        previous: {} as never, current: { sale: {} as never, credit: null }, stockDelta: {}, sentExportId: null,
      } as never],
      capabilities: ALL_CAPABILITIES,
    });
    expect(days).toHaveLength(3);
    expect(days.slice(0, 2).every(day => !day.deliveryResults && !day.saleEdits && !day.visits.some(v => v.customer_key === 'TDA:z'))).toBe(true);
    const last = days[2];
    expect(last.deliveryResults).toHaveLength(1);
    expect(last.saleEdits).toHaveLength(1);
    expect(last.visits.some(v => v.customer_key === 'TDA:z')).toBe(true);
  });

  it('un abono viaja en el lote de su fiado, nunca antes (aunque el fiado esté en el primer lote)', () => {
    const input = many(310);
    // La venta 2 (de las más viejas) es a fiado: cae en el primer lote.
    const index = input.findIndex(item => item.sale.id === 2);
    input[index] = sale(2, input[index].sale.created_at, 'a', { id: 'cr-1', amount: 900 });
    const payment: CreditPaymentRecord = {
      id: 'p1', creditId: 'cr-1', saleId: 2, workerId: 'w1', amount: 300, method: 'cash', paidAt: '2026-12-22T22:00:00.000Z',
      createdAt: '2026-12-22T22:00:00.000Z', sentExportId: null,
    };
    const days = buildMobileWorkdays({
      worker, sales: input, reports: [], stores: [store('a'), store('b'), store('c')], now, capabilities: ALL_CAPABILITIES, creditPayments: [payment],
    });
    const withFiado = days.findIndex(day => (day.creditSales?.length ?? 0) > 0);
    const withPayment = days.findIndex(day => (day.creditPayments?.length ?? 0) > 0);
    expect(withFiado).toBe(0);
    expect(withPayment).toBe(withFiado);
    expect(days.flatMap(day => day.creditPayments ?? [])).toHaveLength(1);
    // Un abono de un fiado que ya viajó antes va en el último lote.
    const later = buildMobileWorkdays({
      worker, sales: many(310), reports: [], stores: [store('a'), store('b'), store('c')], now, capabilities: ALL_CAPABILITIES,
      creditPayments: [{ ...payment, creditId: 'cr-viejo' }],
    });
    expect(later.findIndex(day => (day.creditPayments?.length ?? 0) > 0)).toBe(later.length - 1);
  });

  it('días distintos siguen siendo jornadas distintas y cada uno se parte por su cuenta', () => {
    const other = Array.from({ length: 160 }, (_, i) => sale(1000 + i, `2026-12-21T15:${String(i % 60).padStart(2, '0')}:00.000Z`, 'a'));
    const days = buildMobileWorkdays({ worker, sales: [...many(10), ...other], reports: [], stores: [store('a'), store('b'), store('c')], now });
    expect(days.map(day => day.sales.length)).toEqual([150, 10, 10]);
    expect(new Set(days.map(day => day.export_id)).size).toBe(3);
  });
});

describe('límites del troceo (151 y 300 ventas) y esquema', () => {
  const stores = [store('a'), store('b'), store('c')];
  const build = (count: number) => buildMobileWorkdays({ worker, sales: many(count), reports: [], stores, now });

  it('151 ventas: 150 + 1; la que sobra es la más nueva y conserva su id y su importe', () => {
    const days = build(151);
    expect(days.map(day => day.sales.length)).toEqual([150, 1]);
    expect(days[1].sales[0].local_id).toBe(151);
    expect(days[1].sales[0].id).toBe(`sale-${days[1].shift.id}-151`);
    expect(days[1].sales[0].total).toBe(900);
    expect(days[1].shift.id).toBe(`${days[0].shift.id}-p2`);
  });

  it('300 ventas: exactamente 150 + 150 (sin lote vacío) y el dinero suma igual que sin trocear', () => {
    const days = build(300);
    expect(days.map(day => day.sales.length)).toEqual([150, 150]);
    expect(days.reduce((total, day) => total + (day.summary?.sales_total ?? 0), 0)).toBe(300 * 900);
    expect(days.flatMap(day => day.sales).reduce((total, item) => total + item.total, 0)).toBe(300 * 900);
  });

  it.each([150, 151, 300, 301])('con %i ventas cada lote valida contra el mismo esquema que hoy (validateWorkday) y su JSON es estable', count => {
    for (const day of build(count)) {
      const copy = JSON.parse(JSON.stringify(day));
      expect(() => validateWorkday(copy)).not.toThrow();
      expect(copy).toEqual(day);
      expect(day.sales.length).toBeLessThanOrEqual(MAX_SALES_PER_WORKDAY);
    }
  });

  it('el lote único (≤150) no lleva sufijo y su export_id sale del shift.id', () => {
    const [day] = build(40);
    expect(day.export_id).toBe(`exp-${day.shift.id}`);
    expect(day.shift.id).not.toMatch(/-p\d+$/);
  });
});
