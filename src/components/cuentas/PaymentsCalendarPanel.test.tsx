import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: () => new Promise(() => undefined) }));

import { PaymentsCalendarPanel } from './PaymentsCalendarPanel';
import { groupByDate, whenText } from '../../utils/paymentsCalendar';
import type { CalendarEntry } from '../../services/paymentsCalendar.service';

const entry = (over: Partial<CalendarEntry>): CalendarEntry => ({
  kind: 'debt', date: '2026-12-24', title: 'Aseo SA', amount: 12000, overdue: false, count: 1, debt_id: 1, ...over,
});

describe('calendario de pagos', () => {
  it('muestra el selector de rango y carga mientras llegan los datos', () => {
    const html = renderToStaticMarkup(<PaymentsCalendarPanel />);
    expect(html).toContain('Calendario de pagos');
    expect(html).toContain('30 días');
    expect(html).toContain('Cargando calendario');
  });

  it('dice cuándo es cada pago en palabras', () => {
    expect(whenText('2026-12-23', entry({ date: '2026-12-23' }))).toBe('Hoy');
    expect(whenText('2026-12-23', entry({ date: '2026-12-24' }))).toBe('Mañana');
    expect(whenText('2026-12-23', entry({ date: '2026-12-30' }))).toBe('En 7 días');
    expect(whenText('2026-12-23', entry({ date: '2026-12-20', overdue: true }))).toBe('Vencido hace 3 días');
  });

  it('agrupa por fecha sin reordenar', () => {
    const groups = groupByDate([entry({}), entry({ kind: 'payroll', debt_id: null }), entry({ date: '2026-12-30' })]);
    expect(groups.map(group => [group.date, group.items.length])).toEqual([['2026-12-24', 2], ['2026-12-30', 1]]);
  });
});
