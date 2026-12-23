import { describe, expect, it } from 'vitest';
import { SAVED_LINE, waitingText } from './savedNotice';

describe('waitingText', () => {
  it('con internet o sin pendientes no dice nada', () => {
    expect(waitingText(5, true)).toBeNull();
    expect(waitingText(0, false)).toBeNull();
    expect(waitingText(-1, false)).toBeNull();
    expect(waitingText(Number.NaN, false)).toBeNull();
  });
  it('sin internet cuenta las ventas (singular y plural)', () => {
    expect(waitingText(1, false)).toBe('Sin internet: 1 venta espera para enviarse');
    expect(waitingText(7, false)).toBe('Sin internet: 7 ventas esperan para enviarse');
  });
  it('la línea fija', () => {
    expect(SAVED_LINE).toBe('Guardada en tu celular aunque se apague');
  });
});
