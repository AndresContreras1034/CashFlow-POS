import { describe, expect, it } from 'vitest';
import { isOutside } from './PhoneNotifications';

const zone = (inside: Node[]) => ({ contains: (node: Node) => inside.includes(node) });
const a = {} as Node;
const b = {} as Node;
const c = {} as Node;

describe('cierre del panel de notificaciones', () => {
  it('clic dentro del panel o en la campana no lo cierra', () => {
    expect(isOutside(a, [zone([a]), zone([b])])).toBe(false);
    expect(isOutside(b, [zone([a]), zone([b])])).toBe(false);
  });
  it('clic fuera lo cierra', () => expect(isOutside(c, [zone([a]), zone([b])])).toBe(true));
  it('sin refs montadas (null) cualquier clic cuenta como fuera', () => expect(isOutside(c, [null, null])).toBe(true));
  it('sin objetivo no hace nada', () => expect(isOutside(null, [zone([a])])).toBe(false));
});
