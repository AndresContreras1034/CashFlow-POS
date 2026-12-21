import { describe, expect, it } from 'vitest';
import { pesosInWords } from './moneyWords';

describe('pesosInWords', () => {
  it('lee miles y millones', () => {
    expect(pesosInWords(500_000)).toBe('5 mil pesos');
    expect(pesosInWords(968_000_000)).toBe('9,68 millones de pesos');
    expect(pesosInWords(90_000)).toBe('900 pesos');
    expect(pesosInWords(0)).toBe('');
  });
});
