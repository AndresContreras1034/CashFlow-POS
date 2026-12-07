import { describe, expect, it } from 'vitest';
import { MOCK_WORKER_PROFILES } from './mockWorkforce';
import {
  DEFAULT_STORE_ASSIGNMENTS,
  getAssignedStores,
  getWorkerRouteColor,
  MOCK_STORES,
} from './mockStores';

function distanceKm(a: [number, number], b: [number, number]): number {
  const radians = (degrees: number) => degrees * Math.PI / 180;
  const latitudeDelta = radians(b[0] - a[0]);
  const longitudeDelta = radians(b[1] - a[1]);
  const haversine = Math.sin(latitudeDelta / 2) ** 2
    + Math.cos(radians(a[0])) * Math.cos(radians(b[0])) * Math.sin(longitudeDelta / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine));
}

describe('mock worker store directory', () => {
  it('distributes 30 stores evenly over six nearby municipalities', () => {
    expect(MOCK_STORES).toHaveLength(30);
    expect(MOCK_STORES.filter(store => !store.approximate)).toHaveLength(7);
    const storesPerMunicipality = new Map<string, number>();
    MOCK_STORES.forEach(store => storesPerMunicipality.set(
      store.municipality,
      (storesPerMunicipality.get(store.municipality) ?? 0) + 1,
    ));
    expect([...storesPerMunicipality.keys()].sort()).toEqual(['Anapoima', 'Apulo', 'El Colegio', 'La Mesa', 'Tena', 'Viotá'].sort());
    expect([...storesPerMunicipality.values()]).toEqual([5, 5, 5, 5, 5, 5]);
    for (const worker of MOCK_WORKER_PROFILES) {
      expect(getAssignedStores(MOCK_STORES, DEFAULT_STORE_ASSIGNMENTS, worker.id)).toHaveLength(15);
    }
    expect(new Set(MOCK_WORKER_PROFILES.map((worker, index) => getWorkerRouteColor(worker, index))).size)
      .toBe(MOCK_WORKER_PROFILES.length);
  });

  it('keeps each default worker route within nearby municipality clusters', () => {
    for (const worker of MOCK_WORKER_PROFILES) {
      const locations = getAssignedStores(MOCK_STORES, DEFAULT_STORE_ASSIGNMENTS, worker.id)
        .map(store => store.coordinates);
      const maxDistance = Math.max(...locations.flatMap((location, index) =>
        locations.slice(index + 1).map(other => distanceKm(location, other)),
      ));
      expect(maxDistance).toBeLessThan(15);
    }
  });
});
