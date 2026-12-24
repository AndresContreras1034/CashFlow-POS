import { describe, expect, it } from 'vitest';
import { counterText, failedRead, loadingRead, okRead } from './readState';

describe('readState', () => {
  it('un fallo conserva el último valor y no se ve como 0', () => {
    const failed = failedRead(okRead(3), new Error('sin conexión'));
    expect(failed).toEqual({ status: 'error', last: 3, message: 'sin conexión' });
    expect(counterText(failed)).toBe('3?');
  });
  it('sin valor previo, un fallo muestra «?» y la primera carga «…»', () => {
    expect(counterText(failedRead(loadingRead<number>(), 'x'))).toBe('?');
    expect(counterText(loadingRead<number>())).toBe('…');
  });
  it('con valor, el número tal cual (también 0 real)', () => {
    expect(counterText(okRead(0))).toBe('0');
    expect(counterText(okRead(7))).toBe('7');
  });
  it('recargando conserva el valor anterior', () => {
    expect(counterText(loadingRead(5))).toBe('5');
  });
});
