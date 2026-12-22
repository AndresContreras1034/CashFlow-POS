import { describe, expect, it } from 'vitest';
import { TRAINING_MODULES } from './content';
import { GUIDES, SHOT_HEIGHT, SHOT_WIDTH, guideFor, hits, shotUrl } from './guides';

const files = Object.keys(import.meta.glob('../../public/capacitacion/pantallas/*.jpg'));

describe('recorridos del celular', () => {
  it('cada módulo del celular tiene el suyo', () => {
    for (const module of TRAINING_MODULES) expect(guideFor(module.id).length, module.id).toBeGreaterThan(0);
  });

  it('las imágenes existen y las zonas caen dentro de ellas', () => {
    for (const step of Object.values(GUIDES).flat()) {
      expect(files.some(file => file.endsWith(shotUrl(step.shot))), step.shot).toBe(true);
      const [x, y, width, height] = step.spot;
      expect(x >= 0 && y >= 0 && x + width <= SHOT_WIDTH && y + height <= SHOT_HEIGHT, step.title).toBe(true);
    }
  });

  it('acepta el toque dentro de la zona o muy cerca', () => {
    expect(hits([100, 100, 50, 50], 120, 120)).toBe(true);
    expect(hits([100, 100, 50, 50], 90, 100)).toBe(true);
    expect(hits([100, 100, 50, 50], 300, 120)).toBe(false);
  });
});
