import { describe, expect, it } from 'vitest';
import {
  cashByWorker, cashNotice, cashState, describeDifference, summarizeCash, type WorkdayCashRow,
} from './workdayCash';

const row = (over: Partial<WorkdayCashRow>): WorkdayCashRow => ({
  device_id: 'movil-1', shift_id: 's1', worker_id: 'w1', worker_name: 'Andrés', workday: '2026-12-09',
  opening_amount: 0, closing_expected: 100_000, closing_counted: 100_000, difference: 0, notes: null, ...over,
});

describe('caja de la jornada', () => {
  it('distingue faltante, sobrante y cuadre exacto', () => {
    expect(cashState(-1)).toBe('short');
    expect(cashState(1)).toBe('over');
    expect(cashState(0)).toBe('exact');
  });

  it('describe la diferencia en palabras del dueño', () => {
    expect(describeDifference(-480_000)).toMatch(/^Faltan /);
    expect(describeDifference(500)).toMatch(/^Sobran /);
    expect(describeDifference(0)).toBe('Cuadra exacto');
  });

  it('suma faltantes y sobrantes por separado, sin que uno tape al otro', () => {
    const totals = summarizeCash([row({ difference: -300 }), row({ difference: 100 }), row({ difference: 0 })]);
    expect(totals).toEqual({ shifts: 3, withDifference: 2, shortage: 300, surplus: 100, net: -200 });
  });

  it('sin caja no hay totales ni aviso', () => {
    expect(summarizeCash([])).toEqual({ shifts: 0, withDifference: 0, shortage: 0, surplus: 0, net: 0 });
    expect(cashNotice([])).toBeNull();
    expect(cashNotice([row({})])).toBeNull();
  });

  it('el aviso cuenta los turnos que no cuadran y menciona faltante y sobrante', () => {
    const notice = cashNotice([row({ difference: -300 }), row({ shift_id: 's2', difference: 100 })])!;
    expect(notice).toContain('2 turnos no cuadran');
    expect(notice).toContain('faltan');
    expect(notice).toContain('sobran');
    expect(cashNotice([row({ difference: -300 })])).toContain('1 turno no cuadra');
  });

  it('agrupa por vendedor y pone primero al que más falta', () => {
    const list = cashByWorker([
      row({ worker_id: 'w1', worker_name: 'Andrés', difference: -100 }),
      row({ shift_id: 's2', worker_id: 'w2', worker_name: 'Beatriz', difference: -900 }),
      row({ shift_id: 's3', worker_id: 'w1', worker_name: 'Andrés', difference: 50 }),
    ]);
    expect(list.map(item => item.name)).toEqual(['Beatriz', 'Andrés']);
    expect(list[1]).toMatchObject({ shifts: 2, shortage: 100, surplus: 50, net: -50 });
  });

  it('un turno sin vendedor conocido no rompe la lista', () => {
    const list = cashByWorker([row({ worker_id: null, worker_name: null, difference: -5 })]);
    expect(list[0].name).toBe('Vendedor sin nombre');
  });
});
