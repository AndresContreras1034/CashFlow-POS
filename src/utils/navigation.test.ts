import { describe, expect, it } from 'vitest';
import { NAVIGATION_SHORTCUTS } from './shortcuts';
import { ROUTE_ROLES } from '../routes/access';

describe('menú lateral', () => {
  it('ofrece cada pantalla principal del escritorio', () => {
    const inMenu = new Set<string>(NAVIGATION_SHORTCUTS.map(item => item.path));
    // Pantallas a las que solo se llega desde otra (no van en el menú).
    const reachedFromElsewhere = new Set<string>([
      '/training', // enlace propio al final del menú
      '/developer', // desde Ajustes, con el modo desarrollador
    ]);
    const missing = Object.keys(ROUTE_ROLES).filter(
      path => !inMenu.has(path) && !reachedFromElsewhere.has(path),
    );
    expect(missing).toEqual([]);
  });

  it('incluye Caja: sin ella no hay cómo abrir ni cerrar un turno', () => {
    expect(NAVIGATION_SHORTCUTS.map(item => item.path)).toContain('/cash');
  });
});
