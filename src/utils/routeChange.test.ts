import { describe, expect, it } from 'vitest';
import type { Agenda, AgendaEntry } from './agenda';
import {
  agendaStoreIds, diffRoute, oldRouteDebtLine, oldRouteDebts, routeNoticeFrom, routeNoticeTitle,
} from './routeChange';
import type { StoreDebt } from './storeDebt';

const entry = (id: string, kind: AgendaEntry['kind'], storeId?: string): AgendaEntry => ({ id, kind, storeId, position: 0 });
const agenda = (weeks: Agenda['weeks']): Agenda => ({ version: 1, workerId: 'V1', role: 'seller', updatedAt: '2026-12-23T00:00:00Z', weeks });
const debt = (storeId: string, balance: number, maxDaysOverdue = 0): StoreDebt =>
  ({ storeId, balance, overdueBalance: 0, maxDaysOverdue, openCount: 1, open: [] });

describe('agendaStoreIds', () => {
  it('une todos los días, solo visitas, sin repetir', () => {
    const ids = agendaStoreIds(agenda({
      '1': [entry('a', 'visit', 'T2'), entry('b', 'task'), entry('c', 'delivery', 'T9')],
      '3': [entry('d', 'visit', 'T1'), entry('e', 'visit', 'T2')],
    }));
    expect(ids).toEqual(['T1', 'T2']);
  });
  it('sin agenda: vacío', () => {
    expect(agendaStoreIds(null)).toEqual([]);
  });
});

describe('diffRoute y aviso', () => {
  it('primera agenda no avisa', () => {
    expect(routeNoticeFrom(diffRoute(null, ['T1']), 1)).toBeNull();
  });
  it('misma ruta no avisa', () => {
    expect(routeNoticeFrom(diffRoute(['T1', 'T2'], ['T2', 'T1']), 1)).toBeNull();
  });
  it('separa nuevas y salidas', () => {
    const diff = diffRoute(['T1', 'T2'], ['T2', 'T3', 'T4']);
    expect(diff).toEqual({ added: ['T3', 'T4'], removed: ['T1'] });
    const notice = routeNoticeFrom(diff, 5)!;
    expect(routeNoticeTitle(notice)).toBe('Tu ruta cambió: 2 tiendas nuevas');
    expect(routeNoticeTitle({ addedCount: 1, removedIds: [] })).toBe('Tu ruta cambió: 1 tienda nueva');
    expect(routeNoticeTitle({ addedCount: 0, removedIds: ['T1', 'T2'] })).toBe('Tu ruta cambió: salieron 2 tiendas');
  });
});

describe('oldRouteDebts', () => {
  it('solo las que salieron y deben, de mayor a menor deuda', () => {
    const debts = new Map([['T1', debt('T1', 50_000)], ['T2', debt('T2', 240_000, 9)], ['T3', debt('T3', 1)], ['T5', debt('T5', 0)]]);
    const names = new Map([['T1', 'La Esquina'], ['T2', 'Don Pepe']]);
    const list = oldRouteDebts(['T1', 'T2', 'T4', 'T5'], debts, names);
    expect(list.map(item => item.storeId)).toEqual(['T2', 'T1']);
    expect(oldRouteDebts(['T9'], debts, names)).toEqual([]);
    expect(oldRouteDebtLine(list[0])).toContain('Don Pepe: debe');
    expect(oldRouteDebtLine(list[0])).toContain('vencido 9 d');
    expect(oldRouteDebtLine(list[1])).not.toContain('vencido');
  });
  it('tienda sin nombre guardado', () => {
    const debts = new Map([['X', debt('X', 10)]]);
    expect(oldRouteDebts(['X'], debts, new Map())[0].name).toBe('Tienda eliminada');
  });
});
