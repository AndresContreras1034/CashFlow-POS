import { describe, expect, it } from 'vitest';
import { DEFAULT_STORE_ASSIGNMENTS, MOCK_STORES, MOCK_WORKER_PROFILES } from '../test/fixtures';
import { getAssignedStores, getWorkerRouteColor } from './routeStores';

describe('route stores', () => {
  it('returns only the stores assigned to the worker, north to south', () => {
    const route = getAssignedStores(MOCK_STORES, DEFAULT_STORE_ASSIGNMENTS, 'w1');
    expect(route.length).toBeGreaterThan(0);
    expect(route.every(store => DEFAULT_STORE_ASSIGNMENTS[store.id] === 'w1')).toBe(true);
    const latitudes = route.map(store => store.coordinates[0]);
    expect(latitudes).toEqual([...latitudes].sort((a, b) => b - a));
  });

  it('gives each worker a different route color', () => {
    const colors = MOCK_WORKER_PROFILES.map((worker, index) => getWorkerRouteColor(worker, index));
    expect(new Set(colors).size).toBe(colors.length);
  });

  it('returns nothing when no store is assigned', () => {
    expect(getAssignedStores(MOCK_STORES, {}, 'w1')).toEqual([]);
  });
});
