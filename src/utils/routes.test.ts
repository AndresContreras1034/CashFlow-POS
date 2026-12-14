import { describe, expect, it } from 'vitest';
import { municipalityOf, storesOf, type RouteStore } from './routes';

const store = (id: string, workerId: string | null): RouteStore => ({
  id, name: id, address: '', municipality: 'Sin municipio', coordinates: null, workerId,
});

describe('rutas', () => {
  it('toma el municipio de la dirección', () => {
    expect(municipalityOf('Calle 4, La Mesa')).toBe('La Mesa');
    expect(municipalityOf('Calle 4')).toBe('Sin municipio');
    expect(municipalityOf(null)).toBe('Sin municipio');
  });

  it('agrupa las tiendas de cada vendedor', () => {
    const stores = [store('1', 'w1'), store('2', null), store('3', 'w1')];
    expect(storesOf(stores, 'w1').map(item => item.id)).toEqual(['1', '3']);
  });
});
