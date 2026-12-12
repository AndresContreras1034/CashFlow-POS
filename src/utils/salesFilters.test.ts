import { describe, expect, it } from 'vitest';
import { parseSaleNumber, presetRange } from './salesFilters';

describe('sales filter utilities', () => {
  it('uses local calendar days for presets', () => {
    const now = new Date(2025, 0, 2, 23, 45);
    expect(presetRange('today', now)).toEqual({ from: '2025-01-02', to: '2025-01-02' });
    expect(presetRange('yesterday', now)).toEqual({ from: '2025-01-01', to: '2025-01-01' });
    expect(presetRange('week', now)).toEqual({ from: '2024-12-27', to: '2025-01-02' });
  });

  it.each([['12', 12], ['#12', 12], ['T-000042', 42], ['x', null], ['0', null]])(
    'parses %s',
    (value, expected) => expect(parseSaleNumber(value)).toBe(expected)
  );
});

import { dayLabel, detectPreset, groupSalesByDay } from './salesFilters';

describe('historial de ventas: rangos y días', () => {
  const now = new Date(2025, 0, 2, 15, 0);

  it('reconoce el botón rápido que está aplicado', () => {
    expect(detectPreset('2025-01-02', '2025-01-02', now)).toBe('today');
    expect(detectPreset('2025-01-01', '2025-01-01', now)).toBe('yesterday');
    expect(detectPreset('2024-12-27', '2025-01-02', now)).toBe('week');
    expect(detectPreset('2025-01-01', '2025-01-02', now)).toBeNull();
    expect(detectPreset('', '', now)).toBeNull();
  });

  it('agrupa por día y suma solo las completadas', () => {
    const sale = (created_at: string, status: string, total: number) => ({ created_at, status, total });
    const groups = groupSalesByDay([
      sale(new Date(2025, 0, 2, 14).toISOString(), 'completed', 1000),
      sale(new Date(2025, 0, 2, 10).toISOString(), 'cancelled', 500),
      sale(new Date(2025, 0, 1, 18).toISOString(), 'completed', 2500),
    ]);
    expect(groups.map(group => [group.day, group.sales.length, group.total, group.completed])).toEqual([
      ['2025-01-02', 2, 1000, 1],
      ['2025-01-01', 1, 2500, 1],
    ]);
  });

  it('nombra hoy y ayer', () => {
    expect(dayLabel('2025-01-02', now)).toBe('Hoy');
    expect(dayLabel('2025-01-01', now)).toBe('Ayer');
    expect(dayLabel('2024-12-20', now)).toContain('20');
  });
});
