import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readStayInStore, writeStayInStore } from './stayInStore';

describe('stayInStore', () => {
  const data = new Map<string, string>();
  beforeEach(() => {
    data.clear();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => { data.set(key, value); },
      removeItem: (key: string) => { data.delete(key); },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('arranca apagado', () => {
    expect(readStayInStore('2026-12-23')).toBe(false);
  });
  it('se enciende y se apaga el mismo día', () => {
    writeStayInStore('2026-12-23', true);
    expect(readStayInStore('2026-12-23')).toBe(true);
    writeStayInStore('2026-12-23', false);
    expect(readStayInStore('2026-12-23')).toBe(false);
  });
  it('al día siguiente vuelve a estar apagado', () => {
    writeStayInStore('2026-12-23', true);
    expect(readStayInStore('2026-12-24')).toBe(false);
  });
});
