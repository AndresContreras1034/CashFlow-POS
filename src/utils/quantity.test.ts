import { describe, expect, it } from 'vitest';
import { formatQty, parseQtyInput } from './quantity';

describe('parseQtyInput', () => {
  it('lee enteros y decimales con coma o punto, sin flotantes', () => {
    expect(parseQtyInput('2', false)).toEqual({ ok: true, milli: 2000 });
    expect(parseQtyInput('0,5', true)).toEqual({ ok: true, milli: 500 });
    expect(parseQtyInput('0.125', true)).toEqual({ ok: true, milli: 125 });
    expect(parseQtyInput('1,1', true)).toEqual({ ok: true, milli: 1100 });
    expect(parseQtyInput('0.3', true)).toEqual({ ok: true, milli: 300 });
  });

  it('sin «Caja» rechaza decimales reales pero deja «2,0»', () => {
    expect(parseQtyInput('2,5', false)).toEqual({ ok: false, error: 'only_integers' });
    expect(parseQtyInput('2,0', false)).toEqual({ ok: true, milli: 2000 });
  });

  it('rechaza más de 3 decimales, negativos, vacío y basura', () => {
    expect(parseQtyInput('0,1234', true)).toEqual({ ok: false, error: 'too_many_decimals' });
    expect(parseQtyInput('-1', true)).toEqual({ ok: false, error: 'negative' });
    expect(parseQtyInput('  ', true)).toEqual({ ok: false, error: 'empty' });
    expect(parseQtyInput('1e3', true)).toEqual({ ok: false, error: 'invalid' });
    expect(parseQtyInput('abc', true)).toEqual({ ok: false, error: 'invalid' });
    expect(parseQtyInput('100001', true)).toEqual({ ok: false, error: 'too_big' });
  });
});

describe('formatQty', () => {
  it('muestra enteros sin decimales y fracciones con coma', () => {
    expect(formatQty(3000)).toBe('3');
    expect(formatQty(125)).toBe('0,125');
    expect(formatQty(2500)).toBe('2,5');
    expect(formatQty(-250)).toBe('-0,25');
    expect(formatQty(0)).toBe('0');
  });
});
