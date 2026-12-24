import { describe, expect, it } from 'vitest';
import type { AgendaEntry, AgendaItem } from './agenda';
import { computeCloseSummary } from './closeSummary';
import { computeTruckLoad } from './truckLoad';
import type { DeliveryResultRecord } from './deliveryResults';

const DAY = '2026-12-24';
const entry = (id: string, amountDue: number | undefined, items?: AgendaEntry['items'], extra: Partial<AgendaEntry> = {}): AgendaItem => ({
  day: DAY, done: false,
  entry: { id, kind: 'delivery', saleId: `sale-${id}`, position: 1, ...(amountDue !== undefined ? { amountDue } : {}), ...(items ? { items } : {}), ...extra },
});
const res = (id: string, patch: Partial<DeliveryResultRecord>): DeliveryResultRecord => ({
  id: `r-${id}`, workerId: 'w1', saleId: `sale-${id}`, entryDay: DAY, status: 'delivered', at: '2026-12-24T15:00:00Z', sentExportId: null, ...patch,
});
const rice = { productId: '47', name: 'Arroz', quantity: 3 };
const oil = { productId: '52', name: 'Aceite', quantity: 2, quantityMilli: 2500 };

describe('carga del camión', () => {
  it('suma por producto en milésimas enteras (sin 0,1+0,2)', () => {
    const items = [
      entry('1', 100, [{ lineId: 'a', ...rice }, { lineId: 'b', ...oil }]),
      entry('2', 100, [{ lineId: 'c', ...rice }, { lineId: 'd', productId: '9', name: 'Sal', quantity: 0, quantityMilli: 100 }]),
      entry('3', 100, [{ lineId: 'e', productId: '9', name: 'Sal', quantity: 0, quantityMilli: 200 }]),
    ];
    const load = computeTruckLoad(items, []);
    expect(load.lines.map(line => [line.name, line.total, line.onTruck])).toEqual([['Aceite', 2500, 2500], ['Arroz', 6000, 6000], ['Sal', 300, 300]]);
    expect(load.orders).toBe(3);
    expect(load.withoutDetail).toBe(0);
  });
  it('lo entregado baja la carga; lo parcial resta lo entregado; no entregada sigue en el camión', () => {
    const items = [
      entry('1', 0, [{ lineId: 'a', ...rice }, { lineId: 'b', ...oil }]),
      entry('2', 0, [{ lineId: 'c', ...rice }]),
      entry('3', 0, [{ lineId: 'd', ...rice }]),
    ];
    const results = [
      res('1', { partial: true, items: [{ lineId: 'a', delivered: 2 }, { lineId: 'b', delivered: 1, deliveredMilli: 1500 }] }),
      res('2', {}),
      res('3', { status: 'not_delivered', reason: 'closed' }),
    ];
    const load = computeTruckLoad(items, results);
    const arroz = load.lines.find(line => line.name === 'Arroz')!;
    expect(arroz).toMatchObject({ total: 9000, delivered: 5000, onTruck: 4000 });
    expect(load.lines.find(line => line.name === 'Aceite')).toMatchObject({ total: 2500, delivered: 1500, onTruck: 1000 });
  });
  it('entregas sin detalle: carga incompleta y contada; entregada sin renglones no inventa nada', () => {
    const load = computeTruckLoad([entry('1', 0, [{ lineId: 'a', ...rice }]), entry('2', 0), entry('3', 0, undefined, { itemsTruncated: true })], []);
    expect(load).toMatchObject({ orders: 3, withoutDetail: 2 });
    expect(load.lines).toHaveLength(1);
  });
  it('sin productId agrupa por nombre sin importar mayúsculas; un parcial con renglón ajeno no resta de más', () => {
    const load = computeTruckLoad(
      [entry('1', 0, [{ lineId: 'a', name: 'Panela', quantity: 2 }]), entry('2', 0, [{ lineId: 'b', name: 'PANELA ', quantity: 1 }])],
      [res('1', { partial: true, items: [{ lineId: 'a', delivered: 9 }, { lineId: 'zz', delivered: 5 }] })],
    );
    expect(load.lines).toHaveLength(1);
    expect(load.lines[0]).toMatchObject({ total: 3000, delivered: 2000, onTruck: 1000 });
  });
  it('rendimiento: 200 entregas × 60 renglones', () => {
    const items = Array.from({ length: 200 }, (_, order) => entry(String(order), 0, Array.from({ length: 60 }, (_, index) => ({ lineId: `${order}-${index}`, productId: String(index), name: `P${index}`, quantity: 1 }))));
    const started = Date.now();
    const load = computeTruckLoad(items, []);
    expect(load.lines).toHaveLength(60);
    expect(load.lines[0].total).toBe(200_000);
    expect(Date.now() - started).toBeLessThan(500);
  });
});

describe('resumen de cierre', () => {
  it('cuenta, motivos y dinero en centavos exactos', () => {
    const items = [entry('1', 18_500_000), entry('2', 4_000_000), entry('3', 1_000_000), entry('4', 500_000), entry('5', undefined)];
    const results = [
      res('1', { collected: 18_500_000 }),
      res('2', { partial: true, items: [{ lineId: 'a', delivered: 0 }], collected: 3_000_000 }),
      res('3', { status: 'not_delivered', reason: 'closed' }),
    ];
    const summary = computeCloseSummary(items, results);
    expect(summary).toMatchObject({
      total: 5, delivered: 2, partial: 1, notDelivered: 1, pending: 2, byReason: { closed: 1 },
      dueDelivered: 22_500_000, collected: 21_500_000, toCollect: 1_000_000, overCollected: 0, dueNotDelivered: 1_500_000,
    });
  });
  it('cobrado de más y entrega sin monto no dan NaN ni negativos', () => {
    const summary = computeCloseSummary([entry('1', undefined), entry('2', 1000)], [res('1', { collected: 500 }), res('2', { collected: 1500 })]);
    expect(summary).toMatchObject({ dueDelivered: 1000, collected: 2000, toCollect: 0, overCollected: 1000 });
    expect(Number.isNaN(summary.dueDelivered)).toBe(false);
  });
  it('una no entregada de otro día no cierra la entrega de hoy; una entregada sí', () => {
    const summary = computeCloseSummary([entry('1', 100), entry('2', 100)], [res('1', { status: 'not_delivered', reason: 'absent', entryDay: '2026-12-23' }), res('2', { entryDay: '2026-12-20' })]);
    expect(summary).toMatchObject({ pending: 1, delivered: 1 });
  });
  it('sin entregas: ceros', () => {
    expect(computeCloseSummary([], [])).toMatchObject({ total: 0, delivered: 0, pending: 0, collected: 0 });
  });
  it('el motivo ausente cuenta como «otro»', () => {
    expect(computeCloseSummary([entry('1', 1)], [res('1', { status: 'not_delivered' })]).byReason).toEqual({ other: 1 });
  });
});
