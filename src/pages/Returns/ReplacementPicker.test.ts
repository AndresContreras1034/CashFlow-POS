import { describe, expect, it } from 'vitest';
import { replacementTotal, type ReplacementLine } from './ReplacementPicker';

const line = (price: number, quantity: number) => ({ variant: { price }, quantity }) as ReplacementLine;

describe('replacementTotal', () => {
  it('suma precio por unidades de lo que se lleva', () => {
    expect(replacementTotal([line(5_000, 2), line(700, 1)])).toBe(10_700);
    expect(replacementTotal([])).toBe(0);
  });
});
