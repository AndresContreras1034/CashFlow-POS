import { describe, expect, it } from 'vitest';
import {
  addDays, dateInWeek, driverFormError, mondayOf, moveItem, weekdayLabel, weekdayOf,
} from './deliveries';

describe('entregas', () => {
  it('calcula el día de la semana y el lunes', () => {
    expect(weekdayOf('2026-12-21')).toBe(1);
    expect(weekdayOf('2026-12-27')).toBe(7);
    expect(mondayOf('2026-12-26')).toBe('2026-12-21');
    expect(mondayOf('2026-12-21')).toBe('2026-12-21');
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
    expect(dateInWeek('2026-12-21', 3)).toBe('2026-12-23');
  });

  it('nombra los días', () => {
    expect(weekdayLabel(3)).toBe('Miércoles');
    expect(weekdayLabel(9)).toBe('Día desconocido');
  });

  it('valida el formulario de entregador', () => {
    expect(driverFormError({ name: ' ', phone: '' })).toMatch(/nombre/);
    expect(driverFormError({ name: 'Luis', phone: 'abc' })).toMatch(/teléfono/);
    expect(driverFormError({ name: 'Luis', phone: '300 111 2233' })).toBeNull();
    expect(driverFormError({ name: 'Luis', phone: '' })).toBeNull();
  });

  it('reordena sin mutar', () => {
    const list = ['a', 'b', 'c'];
    expect(moveItem(list, 1, -1)).toEqual(['b', 'a', 'c']);
    expect(moveItem(list, 0, -1)).toEqual(['a', 'b', 'c']);
    expect(moveItem(list, 2, 1)).toEqual(['a', 'b', 'c']);
    expect(list).toEqual(['a', 'b', 'c']);
  });
});
