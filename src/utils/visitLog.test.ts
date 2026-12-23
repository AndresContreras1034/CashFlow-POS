import { describe, expect, it, vi } from 'vitest';
import { buildMobileWorkdays } from './mobileWorkday';
import { departedStoreIds, readVisits, setNoSaleReason, type VisitTiming } from './visitLog';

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

describe('motivo de sin venta tras «Ya salí»', () => {
  const store = new Map<string, string>();
  const stubStorage = () => {
    store.clear();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value); },
      removeItem: (key: string) => { store.delete(key); },
    });
  };
  const noSale = (sent = false): VisitTiming => ({
    storeId: '7', arrivedAt: '2026-12-21T17:00:00.000Z', departedAt: '2026-12-21T17:20:00.000Z',
    outcome: 'no_sale', noSaleReason: 'other', sent,
  });
  const seed = (visits: VisitTiming[]) => store.set('cashflow.mobile.visits', JSON.stringify(visits));
  const now = new Date('2026-12-21T18:00:00Z');

  it('cambia el motivo de una visita sin venta aún no enviada, y llega a la jornada', () => {
    stubStorage(); seed([noSale()]);
    expect(setNoSaleReason('7', '2026-12-21T17:00:00.000Z', 'closed', now)).toBe(true);
    const [workday] = buildMobileWorkdays({
      worker: { id: 'V001', name: 'Ana', role: 'Vendedor' }, sales: [], reports: [], stores: [], now, timings: readVisits(),
    });
    expect(workday.visits[0]).toMatchObject({ outcome: 'no_sale', no_sale_reason: 'closed' });
  });
  it('no toca una visita ya enviada, con venta o de otra llegada', () => {
    stubStorage(); seed([noSale(true)]);
    expect(setNoSaleReason('7', '2026-12-21T17:00:00.000Z', 'price', now)).toBe(false);
    seed([{ ...noSale(), outcome: 'invoiced', noSaleReason: null }]);
    expect(setNoSaleReason('7', '2026-12-21T17:00:00.000Z', 'price', now)).toBe(false);
    seed([noSale()]);
    expect(setNoSaleReason('7', '2026-12-21T09:00:00.000Z', 'price', now)).toBe(false);
    expect(readVisits()[0].noSaleReason).toBe('other');
  });
  it('departedStoreIds cuenta las salidas de hoy aunque no hubo venta', () => {
    const day = (iso: string) => iso.slice(0, 10);
    const ids = departedStoreIds('2026-12-21', day, [noSale(), { ...noSale(), storeId: '8', arrivedAt: '2026-12-20T10:00:00.000Z' }]);
    expect([...ids]).toEqual(['7']);
  });
});
