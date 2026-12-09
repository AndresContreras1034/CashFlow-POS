import { describe, expect, it } from 'vitest';
import { dailyTotals, lastVisitByStore } from './dailySales';
import { MOCK_STORES } from './mockStores';
import { MOCK_WORKER_PROFILES } from './mockWorkforce';
import { EMPTY_SYNC_STATE, SEED_HISTORY } from './workdaySync';

describe('dailySales', () => {
  it('marca como parcial el día en que falta una jornada', () => {
    const days = dailyTotals(MOCK_WORKER_PROFILES, SEED_HISTORY, EMPTY_SYNC_STATE);
    expect(days).toHaveLength(10);
    expect(days[days.length - 1]?.date).toBe('2026-12-08');
    expect(days[days.length - 1]?.total).toBe(0);
    expect(days.find(day => day.date === '2026-12-07')?.missing.map(worker => worker.id)).toEqual(['w2']);
    expect(days.find(day => day.date === '2026-12-05')?.missing).toEqual([]);
  });

  it('relaciona las visitas con las tiendas, incluidas las sucursales', () => {
    const visits = lastVisitByStore(MOCK_STORES, SEED_HISTORY);
    expect(visits.get('jumbo-la-mesa')).toBeDefined();
    expect(visits.get('ara-anapoima-carrera-3')).toBeDefined();
    expect(visits.get('ara-anapoima-calle-12')).toBeDefined();
  });
});
