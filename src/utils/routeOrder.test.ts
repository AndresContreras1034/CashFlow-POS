import { describe, expect, it } from 'vitest';
import type { Agenda, AgendaEntry } from './agenda';
import { nextRouteStore, orderByRoute, routeStoreIds } from './routeOrder';

// 2026-12-23 es miércoles → día '3'.
const visit = (id: string, storeId: string | undefined, position: number): AgendaEntry =>
  ({ id, kind: 'visit', storeId, storeName: 'X', position });
const agenda = (entries: AgendaEntry[]): Agenda =>
  ({ version: 1, workerId: 'w', role: 'seller', updatedAt: '2026-12-23T00:00:00Z', weeks: { '3': entries } });
const stores = ['a', 'b', 'c', 'd'].map(id => ({ id }));
const ids = (list: { id: string }[]) => list.map(item => item.id);

describe('routeStoreIds', () => {
  it('ordena por position, sin repetir y solo visitas con id', () => {
    const result = routeStoreIds(agenda([
      visit('1', 'c', 2), visit('2', 'a', 0), visit('3', undefined, 1), visit('4', 'c', 3),
      { id: '5', kind: 'task', text: 't', position: 4 },
    ]), '2026-12-23');
    expect(result).toEqual(['a', 'c']);
  });
  it('sin agenda o día vacío devuelve []', () => {
    expect(routeStoreIds(null, '2026-12-23')).toEqual([]);
    expect(routeStoreIds(agenda([]), '2026-12-23')).toEqual([]);
    expect(routeStoreIds(agenda([visit('1', 'a', 0)]), '2026-12-24')).toEqual([]);
  });
});

describe('orderByRoute', () => {
  it('sin ruta no cambia el orden', () => {
    expect(ids(orderByRoute(stores, []))).toEqual(['a', 'b', 'c', 'd']);
  });
  it('pone primero la ruta y deja el resto como venía', () => {
    expect(ids(orderByRoute(stores, ['c', 'a', 'zzz']))).toEqual(['c', 'a', 'b', 'd']);
  });
  it('no modifica la lista original', () => {
    orderByRoute(stores, ['d']);
    expect(ids(stores)).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('nextRouteStore', () => {
  it('salta atendidos y el actual', () => {
    expect(nextRouteStore(stores, ['c', 'a', 'd'], new Set(['c']), 'a')?.id).toBe('d');
  });
  it('ignora ids de la ruta que no están entre las tiendas', () => {
    expect(nextRouteStore(stores, ['zzz', 'b'], new Set())?.id).toBe('b');
  });
  it('null si no hay ruta o todo está atendido', () => {
    expect(nextRouteStore(stores, [], new Set())).toBeNull();
    expect(nextRouteStore(stores, ['a'], new Set(['a']))).toBeNull();
  });
});
