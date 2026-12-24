import { describe, expect, it } from 'vitest';
import { NAVIGATION_SHORTCUTS } from './shortcuts';

describe('menú lateral', () => {
  it('Proveedores y Facturas de compra son entradas propias del menú, una tras otra', () => {
    const paths = NAVIGATION_SHORTCUTS.map(item => item.path as string);
    const at = paths.indexOf('/suppliers');
    expect(at).toBeGreaterThanOrEqual(0);
    expect(paths[at + 1]).toBe('/suppliers/purchases');
    expect(NAVIGATION_SHORTCUTS.find(item => item.path === '/suppliers/purchases')?.label).toBe('Facturas de compra');
    expect(new Set(paths).size).toBe(paths.length);
  });
});
