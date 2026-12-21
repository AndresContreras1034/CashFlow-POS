import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { listNotifications, notify } from './notifications';

const stored = new Map<string, string>();
const vibrate = vi.fn();
vi.stubGlobal('window', {
  localStorage: {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => { stored.set(key, value); },
  },
  dispatchEvent: () => true,
});
vi.stubGlobal('navigator', { vibrate, userAgent: 'node' });

describe('avisos del celular', () => {
  beforeEach(() => stored.clear());
  afterAll(() => vi.unstubAllGlobals());

  it('guarda lo más nuevo primero, con tope, y vibra', () => {
    for (let index = 0; index < 45; index += 1) notify(`aviso ${index}`, 'ok', index);
    expect(listNotifications()).toHaveLength(40);
    expect(listNotifications()[0]).toEqual({ at: 44, text: 'aviso 44', tone: 'ok' });
    expect(vibrate).toHaveBeenCalledTimes(45);
  });

  it('ignora un registro dañado', () => {
    stored.set('cashflow.mobile.notifications', '{');
    expect(listNotifications()).toEqual([]);
  });
});
