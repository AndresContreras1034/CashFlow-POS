import { describe, expect, it } from 'vitest';
import { getAssignedStores, type RouteStore } from './routeStores';

const store = (id: string, name: string): RouteStore =>
  ({ id, name, municipality: 'Fusa', address: 'Calle 1', coordinates: [4, -74] });

describe('tienda creada en el celular', () => {
  it('no se duplica cuando vuelve del PC', () => {
    const stores = [store('store-a', 'La 7'), store('12', 'la 7'), store('store-b', 'Nueva')];
    const assignments = { 'store-a': 'V1', 12: 'V1', 'store-b': 'V1' };
    expect(getAssignedStores(stores, assignments, 'V1').map(item => item.id).sort()).toEqual(['12', 'store-b']);
  });
});
