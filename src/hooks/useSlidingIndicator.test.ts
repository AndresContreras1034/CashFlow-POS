import { describe, expect, it } from 'vitest';
import { measureIndicator, type IndicatorHost } from './useSlidingIndicator';

const host = (active: { offsetLeft: number; offsetTop: number; offsetWidth: number; offsetHeight: number } | null) => {
  const vars: Record<string, string> = {};
  const attrs = new Set<string>();
  let lastSelector = '';
  const container: IndicatorHost = {
    querySelector: (selector: string) => { lastSelector = selector; return active; },
    style: { setProperty: (name, value) => { vars[name] = value; } },
    setAttribute: name => { attrs.add(name); },
    removeAttribute: name => { attrs.delete(name); },
  };
  return { container, vars, attrs, selector: () => lastSelector };
};

describe('measureIndicator', () => {
  it('publica la posición y el tamaño del ítem activo', () => {
    const h = host({ offsetLeft: 120, offsetTop: 8, offsetWidth: 96, offsetHeight: 40 });
    expect(measureIndicator(h.container)).toBe(true);
    expect(h.vars).toEqual({ '--pill-x': '120px', '--pill-y': '8px', '--pill-w': '96px', '--pill-h': '40px' });
    expect(h.attrs.has('data-pill-visible')).toBe(true);
  });

  it('busca aria-selected, aria-current y aria-pressed por defecto', () => {
    const h = host({ offsetLeft: 0, offsetTop: 0, offsetWidth: 10, offsetHeight: 10 });
    measureIndicator(h.container);
    expect(h.selector()).toContain('[aria-selected="true"]');
    expect(h.selector()).toContain('[aria-current="page"]');
    expect(h.selector()).toContain('[aria-pressed="true"]');
  });

  it('oculta el indicador si no hay ítem activo o no tiene tamaño', () => {
    const none = host(null);
    none.attrs.add('data-pill-visible');
    expect(measureIndicator(none.container)).toBe(false);
    expect(none.attrs.has('data-pill-visible')).toBe(false);

    const zero = host({ offsetLeft: 0, offsetTop: 0, offsetWidth: 0, offsetHeight: 0 });
    expect(measureIndicator(zero.container)).toBe(false);
    expect(zero.vars).toEqual({});
  });

  it('remide cuando cambia el ítem activo', () => {
    const h = host({ offsetLeft: 4, offsetTop: 4, offsetWidth: 50, offsetHeight: 36 });
    measureIndicator(h.container);
    const h2 = host({ offsetLeft: 60, offsetTop: 4, offsetWidth: 70, offsetHeight: 36 });
    measureIndicator(h2.container);
    expect(h.vars['--pill-x']).toBe('4px');
    expect(h2.vars['--pill-x']).toBe('60px');
  });
});
