import { describe, expect, it } from 'vitest';
import {
  mergeReception, pageLog, parseReception, receptionLine, RECEPTION_MAX_ENTRIES, shortDayLabel, totalsOf, type ReceptionEntry,
} from './receptionSummary';

const e = (key: string, over: Partial<ReceptionEntry> = {}): ReceptionEntry => ({ key, workerName: 'V004', date: '2026-12-22', imported: 41, unresolved: 2, ...over });

describe('resumen de recepción', () => {
  it('etiqueta el día como «mar 22» y formatea la línea', () => {
    expect(shortDayLabel('2026-12-22')).toBe('mar 22');
    expect(shortDayLabel('basura')).toBe('basura');
    expect(receptionLine(e('a'))).toBe('V004 · mar 22: 41 ventas, 2 por resolver');
    expect(receptionLine(e('a', { imported: 1, unresolved: 0 }))).toBe('V004 · mar 22: 1 venta');
  });
  it('acumula, no duplica la misma jornada y respeta el tope', () => {
    const base = [e('a'), e('b')];
    const merged = mergeReception(base, [e('b', { imported: 5 }), e('c')]);
    expect(merged.map(x => x.key)).toEqual(['b', 'c', 'a']);
    expect(merged[0].imported).toBe(5);
    expect(mergeReception(base, [])).toBe(base);
    const many = Array.from({ length: 30 }, (_, i) => e(`k${i}`));
    expect(mergeReception([], many)).toHaveLength(RECEPTION_MAX_ENTRIES);
  });
  it('suma totales y lee JSON dañado como vacío', () => {
    expect(totalsOf([e('a'), e('b', { imported: 9, unresolved: 0 })])).toEqual({ imported: 50, unresolved: 2 });
    expect(parseReception('{no')).toEqual([]);
    expect(parseReception(null)).toEqual([]);
    expect(parseReception(JSON.stringify([e('a'), { x: 1 }]))).toHaveLength(1);
  });
  it('registro: filtra por vendedor y limita', () => {
    const log = ['w1', 'w2', 'w1', 'w1'].map(id => ({ workday: { worker: { id } } }));
    expect(pageLog(log, null, 2)).toMatchObject({ total: 4, rows: { length: 2 } });
    expect(pageLog(log, 'w1', 20)).toMatchObject({ total: 3, rows: { length: 3 } });
    expect(pageLog(log, 'zz', 20).rows).toEqual([]);
  });
});
