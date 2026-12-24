import { afterEach, describe, expect, it, vi } from 'vitest';
import { printReport, printTargetOf, PRINT_TARGET_CLASS, PRINTING_BODY_CLASS } from './printReport';

function fakeNode() {
  const classes = new Set<string>();
  return { classes, classList: { add: (c: string) => classes.add(c), remove: (c: string) => classes.delete(c), contains: (c: string) => classes.has(c) } };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('printReport', () => {
  it('marca solo el bloque del reporte, imprime y deja la página como estaba', () => {
    vi.useFakeTimers();
    const body = fakeNode();
    const block = fakeNode();
    const other = fakeNode();
    vi.stubGlobal('document', { body });
    vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn(), setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms) });
    const seen: boolean[] = [];
    const message = printReport(block as unknown as Element, () => {
      seen.push(block.classes.has(PRINT_TARGET_CLASS), body.classes.has(PRINTING_BODY_CLASS), other.classes.has(PRINT_TARGET_CLASS));
    });
    expect(seen).toEqual([true, true, false]);
    expect(message).toContain('Guardar como PDF');
    vi.advanceTimersByTime(1100);
    expect(block.classes.has(PRINT_TARGET_CLASS)).toBe(false);
    expect(body.classes.has(PRINTING_BODY_CLASS)).toBe(false);
  });

  it('sin bloque avisa en vez de imprimir toda la pantalla', () => {
    const print = vi.fn();
    expect(printReport(null, print)).toContain('No se encontró');
    expect(print).not.toHaveBeenCalled();
    expect(printTargetOf(null)).toBeNull();
  });

  it('el bloque es la sección más cercana al botón', () => {
    const section = {};
    const button = { closest: (selector: string) => (selector.includes('section') ? section : null) };
    expect(printTargetOf(button as unknown as Element)).toBe(section);
  });
});
