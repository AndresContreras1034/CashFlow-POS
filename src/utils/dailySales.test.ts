import { describe, expect, it } from 'vitest';
import { dailyTotals, lastVisitByStore } from './dailySales';
import type { RouteStore } from './routes';
import { FIXTURE_TODAY, MOCK_WORKER_PROFILES, SEED_HISTORY } from './testing/workdayFixtures';
import { EMPTY_SYNC_STATE } from './workdaySync';

const STATE = { ...EMPTY_SYNC_STATE, today: FIXTURE_TODAY };
const names = [...new Set(SEED_HISTORY.flatMap(item => item.visits.map(visit => visit.customer_name ?? '')))]
  .filter(Boolean);
const STORES: RouteStore[] = names.map((name, index) => ({
  id: String(index), name, address: '', municipality: 'Anapoima', coordinates: null, workerId: null,
}));

describe('dailySales', () => {
  it('marca como parcial el día en que falta una jornada', () => {
    const days = dailyTotals(MOCK_WORKER_PROFILES, SEED_HISTORY, STATE);
    expect(days).toHaveLength(10);
    expect(days[days.length - 1]?.date).toBe(FIXTURE_TODAY);
    // Hoy sigue en curso: no cuenta como jornada faltante.
    expect(days[days.length - 1]?.missing).toEqual([]);
    expect(days[days.length - 1]?.total).toBe(0);
    expect(days.find(day => day.date === '2026-12-07')?.missing.map(worker => worker.id)).toEqual(['w2']);
    expect(days.find(day => day.date === '2026-12-05')?.missing).toEqual([]);
  });

  it('relaciona las visitas con las tiendas, incluidas las sucursales', () => {
    const visits = lastVisitByStore(STORES, SEED_HISTORY);
    expect(STORES.length).toBeGreaterThan(0);
    expect(visits.size).toBe(STORES.length);
  });
});
