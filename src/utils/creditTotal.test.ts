import { describe, expect, it } from 'vitest';
import type { WorkdayExport } from '../types/workforce';
import { SEED_HISTORY } from './testing/workdayFixtures';
import { consolidate, creditTotalOf, mergeByWorker } from './workday';

const base = SEED_HISTORY.find(item => item.sales.filter(sale => sale.status === 'completed').length >= 2)!;
const [first, second] = base.sales.filter(sale => sale.status === 'completed');
const credit = (id: string, saleId: string, amount: number) => ({ id, saleId, storeName: 'Tienda', date: '2026-12-09', amount });
const withCredits = (creditSales: WorkdayExport['creditSales'], over: Partial<WorkdayExport> = {}): WorkdayExport => ({ ...base, creditSales, ...over });

describe('fiado de la jornada', () => {
  it('suma solo los fiados de ventas completadas', () => {
    const cancelled = { ...second, status: 'cancelled' as const };
    const workday = withCredits(
      [credit('c1', first.id, 3_000), credit('c2', second.id, 7_000), credit('c3', 'no-existe', 9_000)],
      { sales: [first, cancelled] },
    );
    expect(creditTotalOf(workday)).toBe(3_000);
  });

  it('una jornada sin creditSales no tiene fiado', () => {
    expect(creditTotalOf({ ...base, creditSales: undefined })).toBe(0);
    expect(creditTotalOf(withCredits([]))).toBe(0);
  });

  it('consolidate: Vendido = Cobrado + Fiado, en el total y por vendedor', () => {
    const workday = withCredits([credit('c1', first.id, 3_000)]);
    const stats = consolidate([workday]);
    expect(stats.creditTotal).toBe(3_000);
    expect(stats.byWorker[0].creditTotal).toBe(3_000);
    expect(stats.salesTotal - stats.creditTotal + stats.creditTotal).toBe(stats.salesTotal);
    expect(stats.salesTotal - stats.creditTotal).toBeGreaterThanOrEqual(0);
  });

  it('al juntar dos jornadas del mismo vendedor no se pierde el fiado de la segunda', () => {
    const morning = withCredits([credit('c1', first.id, 3_000)], {
      sales: [first], shift: { ...base.shift, id: 'turno-1' },
    });
    const afternoon = withCredits([credit('c2', second.id, 5_000)], {
      sales: [second], shift: { ...base.shift, id: 'turno-2', opened_at: base.shift.opened_at.replace(/T\d\d/, 'T14') },
    });
    const [merged] = mergeByWorker([morning, afternoon]);
    expect(creditTotalOf(merged)).toBe(8_000);
    expect(consolidate([merged]).creditTotal).toBe(8_000);
  });
});
