import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.stubGlobal('localStorage', {
  getItem: (k: string) => (k === 'cashflow-pos-font-scale' ? 'large' : null),
  setItem: () => undefined,
});

import { TypographySettings } from './TypographySettings';

describe('TypographySettings', () => {
  const html = renderToStaticMarkup(<TypographySettings />);

  it('muestra las 4 escalas y las 6 tipografías en español', () => {
    for (const label of ['Pequeño', 'Normal', 'Grande', 'Muy grande', 'Sistema (predeterminada)', 'Clásica con serifa', 'Redondeada', 'Alta legibilidad', 'Restablecer']) {
      expect(html).toContain(label);
    }
    expect(html.match(/role="radio"/g)).toHaveLength(10);
  });

  it('marca la escala guardada y habilita Restablecer', () => {
    expect(html).toMatch(/aria-checked="true"[^>]*>Grande/);
    expect(html).not.toMatch(/typo-reset"[^>]*disabled/);
  });
});
