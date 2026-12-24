// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { installWheelGuard, shouldBlurOnWheel } from './wheelGuard';

describe('QOE-16 · la rueda no cambia números', () => {
  it('quita el foco al campo numérico enfocado cuando se gira la rueda', () => {
    const off = installWheelGuard(document);
    const input = document.createElement('input');
    input.type = 'number';
    document.body.appendChild(input);
    input.focus();
    expect(document.activeElement).toBe(input);
    input.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 100 }));
    expect(document.activeElement).not.toBe(input);
    off();
    input.remove();
  });

  it('no toca campos de texto ni campos sin foco', () => {
    const text = document.createElement('input');
    text.type = 'text';
    document.body.appendChild(text);
    text.focus();
    expect(shouldBlurOnWheel(text, document.activeElement)).toBe(false);
    const num = document.createElement('input');
    num.type = 'number';
    document.body.appendChild(num);
    expect(shouldBlurOnWheel(num, document.activeElement)).toBe(false);
    expect(shouldBlurOnWheel(null, null)).toBe(false);
    text.remove(); num.remove();
  });

  it('quitar el guardián devuelve el comportamiento anterior', () => {
    const off = installWheelGuard(document);
    off();
    const input = document.createElement('input');
    input.type = 'number';
    document.body.appendChild(input);
    input.focus();
    input.dispatchEvent(new WheelEvent('wheel', { bubbles: true }));
    expect(document.activeElement).toBe(input);
    input.remove();
  });
});
