import { describe, expect, it } from 'vitest';
import type { RouteStore } from './routeStores';
import { matchesQuery, pickStores } from './storePicker';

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

describe('pickStores con ruta del día', () => {
  const pick = (routeIds: string[], visited: string[] = []) =>
    pickStores(stores, { query: '', municipality: '', visited: new Set(visited), routeIds }).map(item => item.id);
  it('ordena por la ruta y deja el resto después', () => {
    expect(pick(['3', '1'])).toEqual(['3', '1', '2']);
  });
  it('las atendidas siguen al final', () => {
    expect(pick(['3', '1'], ['3'])).toEqual(['1', '2', '3']);
  });
  it('sin ruta no cambia el orden', () => {
    expect(pick([])).toEqual(['1', '2', '3']);
  });
});

describe('matchesQuery', () => {
  it('ignora tildes y mayúsculas, exige todas las palabras y acepta búsqueda vacía', () => {
    expect(matchesQuery('José Pérez', 'jose')).toBe(true);
    expect(matchesQuery('José Pérez', 'PEREZ jo')).toBe(true);
    expect(matchesQuery('José Pérez', 'jose gomez')).toBe(false);
    expect(matchesQuery('Tienda eliminada', '  ')).toBe(true);
  });
});
