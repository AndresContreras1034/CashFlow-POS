import { describe, expect, it } from 'vitest';
import { colombiaDay } from './liveDay';
import { addDays, compareWeeks, summarizeWeek, weekDays, weekStart, weekTitle } from './weekReport';

describe('semana de lunes a domingo', () => {
  it('el lunes es el inicio; el domingo pertenece a la semana que termina', () => {
    expect(weekStart('2026-12-21')).toBe('2026-12-21'); // lunes
    expect(weekStart('2026-12-27')).toBe('2026-12-21'); // domingo
    expect(weekStart('2026-12-28')).toBe('2026-12-28');
  });
  it('cruza mes y año', () => {
    expect(weekDays('2026-12-28')).toEqual([
      '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03',
    ]);
    expect(weekStart('2027-01-01')).toBe('2026-12-28');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
  });
  it('titula bien una semana dentro de un mes, entre meses y entre años', () => {
    expect(weekTitle('2026-12-14')).toBe('14 – 20 dic 2026');
    expect(weekTitle('2026-11-30')).toBe('30 nov – 6 dic 2026');
    expect(weekTitle('2026-12-28')).toBe('28 dic 2026 – 3 ene 2027');
  });
  it('usa el día de Colombia (UTC-5) y no el del servidor', () => {
    expect(colombiaDay('2026-12-28T04:59:00Z')).toBe('2026-12-27'); // 23:59 del domingo en Bogotá
    expect(colombiaDay('2026-12-28T05:00:00Z')).toBe('2026-12-28'); // medianoche del lunes
    expect(weekStart(colombiaDay('2026-12-28T04:59:00Z'))).toBe('2026-12-21');
    expect(weekStart(colombiaDay('2026-12-28T05:00:00Z'))).toBe('2026-12-28');
  });
});

describe('resumen semanal', () => {
  const sales = [
    { day: '2026-12-21', storeId: 'a', sales: 2, total: 100_000, unsent: 0 },
    { day: '2026-12-21', storeId: 'b', sales: 1, total: 50_000, unsent: 1 },
    { day: '2026-12-23', storeId: 'a', sales: 1, total: 30_000, unsent: 0 },
    { day: '2026-12-14', storeId: 'a', sales: 1, total: 100_000, unsent: 0 },
  ];
  const marks = [{ day: '2026-12-21', storeId: 'c' }, { day: '2026-12-21', storeId: 'a' }];
  const week = summarizeWeek('2026-12-21', sales, marks);

  it('suma por día, tiendas distintas y ventas sin enviar', () => {
    expect(week.days).toHaveLength(7);
    expect(week.days[0]).toMatchObject({ day: '2026-12-21', sales: 3, total: 150_000, visits: 3, storesWithSale: 2 });
    expect(week.sales).toBe(4);
    expect(week.total).toBe(180_000);
    expect(week.unsent).toBe(1);
    expect(week.days[1]).toMatchObject({ sales: 0, total: 0, visits: 0 });
  });
  it('compara con la semana anterior solo si hubo ventas', () => {
    const previous = summarizeWeek('2026-12-14', sales, marks);
    expect(compareWeeks(week, previous)).toEqual({ hasPrevious: true, difference: 80_000, percent: 80 });
    const none = summarizeWeek('2026-12-07', sales, marks);
    expect(compareWeeks(week, none)).toEqual({ hasPrevious: false, difference: 180_000, percent: null });
  });
});
