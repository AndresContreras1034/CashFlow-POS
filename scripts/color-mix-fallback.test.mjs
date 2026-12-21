import postcss from 'postcss';
import { describe, expect, it } from 'vitest';
import { colorMixFallback, resolveValue, themeVariables } from './color-mix-fallback.mjs';

const vars = { '--accent': '#D71920', '--dim': 'color-mix(in srgb, var(--accent) 12%, transparent)' };

describe('respaldo de color-mix para celulares antiguos', () => {
  it('calcula transparencias, mezclas opacas y variables encadenadas', () => {
    expect(resolveValue('var(--dim)', vars)).toBe('rgba(215, 25, 32, 0.12)');
    expect(resolveValue('1px solid color-mix(in srgb, #000 50%, #fff)', vars)).toBe('1px solid rgba(128, 128, 128, 1)');
    expect(resolveValue('color-mix(in srgb, var(--desconocido) 10%, white)', vars)).toBeNull();
  });

  it('agrega la regla solo para navegadores sin color-mix', async () => {
    const { css } = await postcss([colorMixFallback(vars)]).process('.a { background: color-mix(in srgb, var(--accent) 10%, white); color: red; }', { from: undefined });
    expect(css).toContain('@supports not (color: color-mix(in srgb, red 50%, blue))');
    expect(css).toContain('rgba(251, 232, 233, 1)');
  });

  it('lee el tema real', () => {
    expect(resolveValue('var(--stock-out-dim)', themeVariables())).toMatch(/^rgba\(/);
  });
});
