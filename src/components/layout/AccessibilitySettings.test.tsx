import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AccessibilitySettings } from './AccessibilitySettings';
import { BATTERY_SAVER_EXPLAIN } from '../../utils/accessibility';

describe('AccessibilitySettings', () => {
  it('muestra letra, modo sol y ahorro con la explicación de una línea', () => {
    const html = renderToString(<AccessibilitySettings />);
    for (const text of ['Tamaño de letra', 'Muy grande', 'Modo sol', 'Ahorro de batería', 'Activado']) expect(html).toContain(text);
    expect(html).toContain(BATTERY_SAVER_EXPLAIN.slice(0, 30));
    expect(html).toContain('aria-checked="true"');
  });
});
