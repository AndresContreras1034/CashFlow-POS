import { describe, expect, it } from 'vitest';
import { COLLAPSED_KEY, nextFocusIndex, readCollapsed, trapTabIndex, writeCollapsed } from './sidebarLayout';

const memory = () => {
  const data = new Map<string, string>();
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), data };
};

describe('persistencia del modo colapsado', () => {
  it('guarda y recupera la preferencia', () => {
    const storage = memory();
    expect(readCollapsed(storage)).toBe(false);
    writeCollapsed(true, storage);
    expect(storage.data.get(COLLAPSED_KEY)).toBe('1');
    expect(readCollapsed(storage)).toBe(true);
    writeCollapsed(false, storage);
    expect(readCollapsed(storage)).toBe(false);
  });

  it('tolera almacenamiento ausente o que falla', () => {
    expect(readCollapsed(null)).toBe(false);
    expect(() => writeCollapsed(true, null)).not.toThrow();
    const broken = { getItem: () => { throw new Error('x'); }, setItem: () => { throw new Error('x'); } };
    expect(readCollapsed(broken)).toBe(false);
    expect(() => writeCollapsed(true, broken)).not.toThrow();
  });
});

describe('navegación por teclado', () => {
  it('flechas, inicio y fin se mueven con vuelta circular', () => {
    expect(nextFocusIndex('ArrowDown', 0, 3)).toBe(1);
    expect(nextFocusIndex('ArrowDown', 2, 3)).toBe(0);
    expect(nextFocusIndex('ArrowUp', 0, 3)).toBe(2);
    expect(nextFocusIndex('ArrowUp', 2, 3)).toBe(1);
    expect(nextFocusIndex('Home', 2, 3)).toBe(0);
    expect(nextFocusIndex('End', 0, 3)).toBe(2);
    expect(nextFocusIndex('a', 0, 3)).toBeNull();
    expect(nextFocusIndex('ArrowDown', -1, 3)).toBe(0);
    expect(nextFocusIndex('ArrowDown', 0, 0)).toBeNull();
  });

  it('la trampa de foco del cajón cicla en los extremos', () => {
    expect(trapTabIndex(false, 4, 5)).toBe(0);
    expect(trapTabIndex(true, 0, 5)).toBe(4);
    expect(trapTabIndex(true, -1, 5)).toBe(4);
    expect(trapTabIndex(false, 2, 5)).toBeNull();
    expect(trapTabIndex(true, 2, 5)).toBeNull();
    expect(trapTabIndex(false, 0, 0)).toBeNull();
  });
});
