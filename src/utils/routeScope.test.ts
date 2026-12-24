// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { ROUTE_SCOPE_KEY, effectiveScope, readScopeChoice, todayStores, writeScopeChoice } from './routeScope';
import { pickStores } from './storePicker';
import { weekdayNumber } from './agenda';

const store = (id: string) => ({ id, name: id, address: '', municipality: 'Cali', coordinates: [0, 0] as [number, number] });

describe('routeScope', () => {
  beforeEach(() => globalThis.localStorage?.clear());

  it('usa 1 = lunes … 7 = domingo (hora Colombia)', () => {
    expect(weekdayNumber('2026-12-21')).toBe(1);
    expect(weekdayNumber('2026-12-27')).toBe(7);
  });

  it('todayStores deja solo las de la ruta, en su orden, ignorando ids ajenos', () => {
    const all = [store('A'), store('B'), store('C'), store('D')];
    expect(todayStores(all, ['C', 'X', 'A']).map(s => s.id)).toEqual(['C', 'A']);
    expect(todayStores(all, [])).toEqual([]);
  });

  it('effectiveScope: sin tiendas hoy cae en «Todas» con aviso; con tiendas, «Hoy» por defecto', () => {
    expect(effectiveScope('today', 0)).toEqual({ scope: 'all', noToday: true });
    expect(effectiveScope(null, 3)).toEqual({ scope: 'today', noToday: false });
    expect(effectiveScope('all', 3)).toEqual({ scope: 'all', noToday: false });
  });

  it('recuerda la elección solo durante el día', () => {
    expect(readScopeChoice('2026-12-21')).toBeNull();
    writeScopeChoice('2026-12-21', 'all');
    expect(readScopeChoice('2026-12-21')).toBe('all');
    expect(readScopeChoice('2026-12-22')).toBeNull();
    globalThis.localStorage.setItem(ROUTE_SCOPE_KEY, '{"day":"2026-12-22","scope":"x"}');
    expect(readScopeChoice('2026-12-22')).toBeNull();
    globalThis.localStorage.setItem(ROUTE_SCOPE_KEY, 'basura{');
    expect(readScopeChoice('2026-12-22')).toBeNull();
  });

  it('pickStores con onlyIds filtra y conserva el orden de la ruta', () => {
    const all = [store('A'), store('B'), store('C')];
    const shown = pickStores(all, { query: '', municipality: '', visited: new Set(), routeIds: ['C', 'A'], onlyIds: new Set(['C', 'A']) });
    expect(shown.map(s => s.id)).toEqual(['C', 'A']);
    expect(pickStores(all, { query: '', municipality: '', visited: new Set() }).length).toBe(3);
  });
});
