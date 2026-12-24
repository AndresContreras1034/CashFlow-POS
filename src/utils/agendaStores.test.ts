import { describe, expect, it } from 'vitest';
import type { RouteStore } from './routes';
import { addableStores, addSummary, filterAddable, municipalitiesOf, planAddStores } from './agendaStores';

const s = (id: number, name: string, workerId: string | null, municipality = 'Girardot', address = ''): RouteStore =>
  ({ id: String(id), name, address, municipality, coordinates: null, workerId });

const stores = [
  s(1, 'Tienda Uno', 'ana'), s(2, 'Tienda Dos', null), s(3, 'Tienda Tres', 'luis'),
  s(4, 'Panadería Ñoño', 'ana', 'Melgar', 'Calle 5'), s(5, 'Tienda Cinco', 'ana'),
];

describe('agregar tiendas al día', () => {
  it('ofrece las del trabajador y las libres; nunca las de otro ni las ya agregadas', () => {
    const list = addableStores(stores, 'ana', new Set([5]));
    expect(list.map(i => [i.store.id, i.owner])).toEqual([['1', 'mine'], ['2', 'free'], ['4', 'mine']]);
  });

  it('filtra en memoria por texto sin tildes y por municipio', () => {
    const list = addableStores(stores, 'ana', new Set());
    expect(filterAddable(list, 'panaderia nono', '').map(i => i.store.id)).toEqual(['4']);
    expect(filterAddable(list, '', 'Melgar').map(i => i.store.id)).toEqual(['4']);
    expect(filterAddable(list, 'calle 5', 'Girardot')).toEqual([]);
    expect(municipalitiesOf(list)).toEqual(['Girardot', 'Melgar']);
  });

  it('el plan asigna solo las libres y visita todas las elegidas, en orden', () => {
    const list = addableStores(stores, 'ana', new Set());
    expect(planAddStores(list, new Set(['2', '4']))).toEqual({ toAssign: ['2'], toVisit: [2, 4] });
    expect(planAddStores(list, new Set())).toEqual({ toAssign: [], toVisit: [] });
  });

  it('el mensaje singular/plural', () => {
    expect(addSummary(1, 0)).toBe('1 tienda agregada al día');
    expect(addSummary(3, 2)).toBe('3 tiendas agregadas al día (2 se asignaron al trabajador)');
  });
});
