import { describe, expect, it } from 'vitest';
import { parseAgenda, weekdayNumber, type Agenda, type AgendaEntry, type DayRole } from './agenda';
import { effectiveRole, hasDeliveriesOn } from './effectiveRole';
import { ALL_CAPABILITIES, CAPABILITY_NAMES, NO_CAPABILITIES, parseCapabilities } from './pcCapabilities';

// 2026-12-23 es miércoles (3); 2026-12-24 jueves (4).
const WED = '2026-12-23';
const delivery: AgendaEntry = { id: 'd1', kind: 'delivery', saleId: '1', position: 1 };
const visit: AgendaEntry = { id: 'v1', kind: 'visit', storeId: '1', position: 1 };
const agendaOf = (role: 'seller' | 'deliverer', dayRoles: Agenda['dayRoles'], wednesday: AgendaEntry[]): Agenda => ({
  version: 1, workerId: 'w1', role, updatedAt: '2026-12-23T08:00:00Z', dayRoles,
  weeks: { '1': [], '2': [], '3': wednesday, '4': [], '5': [], '6': [], '7': [] },
});

describe('capacidad rolePerDay', () => {
  it('apagada por defecto; solo 1/true la enciende; no entra en CAPABILITY_NAMES', () => {
    expect(NO_CAPABILITIES.rolePerDay).toBe(false);
    expect(ALL_CAPABILITIES.rolePerDay).toBe(false);
    expect(parseCapabilities({}).rolePerDay).toBe(false);
    expect(parseCapabilities({ rolePerDay: 1 }).rolePerDay).toBe(true);
    expect(parseCapabilities({ rolePerDay: true }).rolePerDay).toBe(true);
    for (const value of ['1', 0, 2, null, 'true', {}, [1]]) expect(parseCapabilities({ rolePerDay: value }).rolePerDay).toBe(false);
    expect(CAPABILITY_NAMES).not.toContain('rolePerDay');
  });
});

describe('effectiveRole: 4 roles × con/sin entregas × capacidad encendida/apagada', () => {
  const cases: Array<[string, 'seller' | 'deliverer', DayRole | undefined, boolean, DayRole, DayRole]> = [
    // [descripción, role base, dayRoles[3], hay entregas hoy, esperado con capacidad ON, esperado OFF]
    ['sin dayRoles, vendedor, sin entregas', 'seller', undefined, false, 'seller', 'seller'],
    ['sin dayRoles, vendedor, con entregas (las entregas no se ocultan)', 'seller', undefined, true, 'both', 'seller'],
    ['sin dayRoles, entregador, sin entregas', 'deliverer', undefined, false, 'deliverer', 'deliverer'],
    ['sin dayRoles, entregador, con entregas', 'deliverer', undefined, true, 'deliverer', 'deliverer'],
    ['día seller, sin entregas', 'deliverer', 'seller', false, 'seller', 'deliverer'],
    ['día seller, CON entregas hoy: se muestran igual (both)', 'deliverer', 'seller', true, 'both', 'deliverer'],
    ['día deliverer, sin entregas', 'seller', 'deliverer', false, 'deliverer', 'seller'],
    ['día deliverer, con entregas', 'seller', 'deliverer', true, 'deliverer', 'seller'],
    ['día both, sin entregas', 'seller', 'both', false, 'both', 'seller'],
    ['día both, con entregas', 'deliverer', 'both', true, 'both', 'deliverer'],
  ];
  it.each(cases)('%s', (_name, role, dayRole, withDeliveries, on, off) => {
    const agenda = agendaOf(role, dayRole ? { '3': dayRole } : undefined, withDeliveries ? [visit, delivery] : [visit]);
    expect(effectiveRole(agenda, WED, true)).toBe(on);
    expect(effectiveRole(agenda, WED, false)).toBe(off);
  });
  it('el día de HOY decide: otro día de la semana no cambia el de hoy (medianoche de Colombia)', () => {
    const agenda = agendaOf('seller', { '3': 'deliverer', '4': 'both' }, []);
    expect(weekdayNumber('2026-12-23')).toBe(3);
    expect(effectiveRole(agenda, '2026-12-23', true)).toBe('deliverer'); // 23:59 del miércoles
    expect(effectiveRole(agenda, '2026-12-24', true)).toBe('both'); // 00:01 del jueves
    expect(effectiveRole(agenda, '2026-12-25', true)).toBe('seller'); // viernes sin fila = role base
  });
  it('hasDeliveriesOn mira solo las entregas de ese día', () => {
    const agenda = agendaOf('seller', undefined, [delivery]);
    expect(hasDeliveriesOn(agenda, WED)).toBe(true);
    expect(hasDeliveriesOn(agenda, '2026-12-24')).toBe(false);
  });
});

describe('parseAgenda: dayRoles', () => {
  const base = { version: 1, workerId: 'w1', role: 'seller', updatedAt: '2026-12-23T08:00:00Z', weeks: { '1': [] } };
  const parse = (extra: Record<string, unknown>) => parseAgenda(JSON.stringify({ ...base, ...extra })).agenda;
  it('agenda vieja: ni la clave dayRoles (mismas claves que antes)', () => {
    expect(Object.keys(parse({})).sort()).toEqual(['role', 'updatedAt', 'version', 'weeks', 'workerId']);
    expect('dayRoles' in parse({ dayRoles: {} })).toBe(false);
  });
  it('lee los válidos e ignora clave fuera de 1..7, valor desconocido y tipos raros', () => {
    expect(parse({ dayRoles: { '1': 'seller', '3': 'both', '6': 'deliverer' } }).dayRoles).toEqual({ '1': 'seller', '3': 'both', '6': 'deliverer' });
    expect(parse({ dayRoles: { '9': 'seller', '0': 'both', '2': 'x', '4': 3, '5': 'deliverer', constructor: 'both' } }).dayRoles).toEqual({ '5': 'deliverer' });
    for (const bad of [[], 'seller', 7, null, true, { '9': 'seller' }, ['seller', 'both']]) expect('dayRoles' in parse({ dayRoles: bad }), JSON.stringify(bad)).toBe(false);
  });
  it('un dayRoles roto nunca tumba la agenda', () => {
    expect(parse({ dayRoles: '💥' }).role).toBe('seller');
  });
});
