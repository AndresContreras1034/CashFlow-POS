import { describe, expect, it } from 'vitest';
import { groupAmount, pastedAmount, ungroupAmount } from './moneyText';

describe('puntos de miles', () => {
  it('agrupa y desagrupa sin cambiar el valor', () => {
    expect(groupAmount('1700000')).toBe('1.700.000');
    expect(groupAmount('1700000.5')).toBe('1.700.000,5');
    expect(groupAmount('')).toBe('');
    expect(ungroupAmount('1.700.000', 0)).toBe('1700000');
    expect(ungroupAmount('1.700.000,5', 2)).toBe('1700000.5');
  });

  it('escribir tras el cero inicial o pegar desde Excel no cambia la cifra', () => {
    expect(ungroupAmount('028000', 0)).toBe('28000');
    expect(ungroupAmount('0', 0)).toBe('0');
    expect(pastedAmount('$ 28,000', 0)).toBe('28000');
    expect(pastedAmount('28000.00', 0)).toBe('28000');
    expect(pastedAmount('1,700,000.50', 2)).toBe('1700000.50');
    expect(pastedAmount('28.000', 0)).toBeNull();
  });

  it('borrar una cifra no la convierte en decimal', () => {
    expect(ungroupAmount('12.50', 2)).toBe('1250');
    expect(ungroupAmount('12.', 2)).toBe('12.');
    expect(ungroupAmount('28000,50', 0)).toBe('28000');
  });
});
