import { describe, expect, it } from 'vitest';
import { buildMobileWorkdays } from './mobileWorkday';
import { departedStoreIds, type VisitTiming } from './visitLog';

const timing = (sent = false): VisitTiming => ({
  storeId: '7', arrivedAt: '2026-12-21T17:00:00.000Z', departedAt: '2026-12-21T17:20:00.000Z',
  outcome: 'invoiced', noSaleReason: null, sent,
});
const build = (timings: VisitTiming[]) => buildMobileWorkdays({
  worker: { id: 'V001', name: 'Ana', role: 'Vendedor' }, sales: [], reports: [], stores: [],
  now: new Date('2026-12-21T18:00:00Z'), timings,
});

describe('salida de una tienda', () => {
  it('se envía sola, con llegada y salida', () => {
    const [workday] = build([timing()]);
    expect(workday.visits[0]).toMatchObject({
      customer_key: 'TDA:7', outcome: 'invoiced',
      arrived_at: '2026-12-21T12:00:00-05:00', departed_at: '2026-12-21T12:20:00-05:00',
    });
    expect(workday.shift.closed_at).toBe('2026-12-21T12:21:00-05:00');
  });
  it('no se repite cuando ya se envió', () => {
    expect(build([timing(true)])).toEqual([]);
  });
});

describe('departedStoreIds', () => {
  it('cuenta las salidas de hoy aunque no hubo venta', () => {
    const day = (iso: string) => iso.slice(0, 10);
    const noSale = { ...timing(), outcome: 'no_sale' as const, noSaleReason: 'other' as const };
    const ids = departedStoreIds('2026-12-21', day, [noSale, { ...noSale, storeId: '8', arrivedAt: '2026-12-20T10:00:00.000Z' },
      { ...noSale, storeId: '9', departedAt: null }]);
    expect([...ids]).toEqual(['7']);
  });
});
