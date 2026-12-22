import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FIXTURE_TODAY, MOCK_WORKER_PROFILES, SEED_HISTORY } from '../../utils/testing/workdayFixtures';
import { buildWeeklyClose } from '../../utils/weeklyClose';
import { WeeklyCloseView } from './WeeklyClose';

const close = (weekStart: string, today = FIXTURE_TODAY, workdays = SEED_HISTORY) => buildWeeklyClose({
  workers: MOCK_WORKER_PROFILES, workdays: workdays.map(payload => ({ payload, complete: true })), absences: [], today, weekStart,
});

describe('pestaña Cierre semanal', () => {
  it('sin jornadas dice la verdad y no pinta una tabla de ceros', () => {
    const html = renderToString(<WeeklyCloseView close={close('2026-10-05')} scopeName="Todo el equipo" />);
    expect(html).toContain('Sin jornadas esta semana');
    expect(html).not.toContain('<table');
  });

  it('una semana parcial muestra el aviso, el total y la comparación', () => {
    const html = renderToString(<WeeklyCloseView close={close('2026-12-07', '2026-12-08')} scopeName="Todo el equipo" />);
    expect(html).toContain('Faltan 1 jornada por importar');
    expect(html).toContain('Total semana');
    expect(html).toContain('Parcial');
    expect(html).toContain('Frente a la semana anterior');
    expect(html).toContain('Semana anterior');
    expect(html).toContain('Por vendedor');
  });

  it('una semana completa y cerrada se marca como final, sin avisos', () => {
    const items = SEED_HISTORY.filter(item => item.shift.opened_at.slice(0, 10) >= '2026-11-30');
    // Sin faltantes: se marcan como ausencias las jornadas que no llegaron.
    const absences = ['w2|2026-12-04'];
    const full = buildWeeklyClose({
      workers: MOCK_WORKER_PROFILES, workdays: items.map(payload => ({ payload, complete: true })), absences, today: '2026-12-14', weekStart: '2026-11-30',
    });
    const html = renderToString(<WeeklyCloseView close={full} scopeName="Todo el equipo" />);
    expect(html).not.toContain('weekly-notices');
    expect(html).toContain('Final');
  });
});
