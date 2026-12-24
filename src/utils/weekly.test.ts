import { describe, expect, it } from 'vitest';
import type { WeeklyComparison } from '../services/receivables.service';
import { barHeights, compareText, weeklyCsv, weeklySentence } from './weekly';

const m = (sales: number) => ({ sales, tickets: 1, profit: 0, credit: 0 });
const report: WeeklyComparison = {
  today: '2026-12-23',
  weeks: [{ week_start: '2026-12-14', days: 7, current: m(100), year_ago: m(50) }, { week_start: '2026-12-21', days: 3, current: m(200), year_ago: m(100) }],
  days: [], vs_last_week_bps: -800, vs_year_ago_bps: 300, previous_week: m(0), previous_year: m(0),
};

describe('semana a semana', () => {
  it('la frase dice arriba/abajo y nunca inventa porcentajes sin base', () => {
    expect(compareText(-800, 'la semana pasada')).toBe('8 % abajo de la semana pasada');
    expect(compareText(300, 'hace un año')).toBe('3 % arriba de hace un año');
    expect(compareText(null, 'hace un año')).toBe('sin datos de hace un año para comparar');
    expect(compareText(0, 'la semana pasada')).toBe('igual que la semana pasada');
    expect(weeklySentence(report)).toBe('Vas 8 % abajo de la semana pasada y 3 % arriba de hace un año (mismos días).');
  });

  it('las barras se escalan a la mayor', () => {
    expect(barHeights(report)).toEqual([{ current: 50, yearAgo: 25 }, { current: 100, yearAgo: 50 }]);
  });

  it('el CSV trae una fila por semana', () => {
    expect(weeklyCsv(report, 0).rows).toHaveLength(2);
  });
});
