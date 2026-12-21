import { describe, expect, it } from 'vitest';
import type { RouteStore } from './routeStores';
import { pickStores } from './storePicker';

const store = (id: string, name: string, municipality: string): RouteStore =>
  ({ id, name, municipality, address: 'Calle 1', coordinates: [4, -74] });
const stores = [store('1', 'Tienda José', 'Fusa'), store('2', 'La Esquina', 'Arbeláez'), store('3', 'Don Pepe', 'Fusa')];
const ids = (query: string, municipality = '', visited: string[] = []) =>
  pickStores(stores, { query, municipality, visited: new Set(visited) }).map(item => item.id);

describe('pickStores', () => {
  it('busca sin tildes y por varias palabras', () => {
    expect(ids('jose fusa')).toEqual(['1']);
    expect(ids('arbelaez')).toEqual(['2']);
  });
  it('filtra por municipio', () => {
    expect(ids('', 'Fusa')).toEqual(['1', '3']);
  });
  it('deja las atendidas al final sin ocultarlas', () => {
    expect(ids('', '', ['1'])).toEqual(['2', '3', '1']);
  });
});
