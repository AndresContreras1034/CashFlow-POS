// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { listNotifications, notify } from './notifications';

describe('avisos del celular', () => {
  beforeEach(() => window.localStorage.clear());

  it('guarda lo más nuevo primero, con tope, y vibra', () => {
    const vibrate = vi.fn();
    Object.defineProperty(navigator, 'vibrate', { value: vibrate, configurable: true });
    for (let index = 0; index < 45; index += 1) notify(`aviso ${index}`, 'ok', index);
    expect(listNotifications()).toHaveLength(40);
    expect(listNotifications()[0]).toEqual({ at: 44, text: 'aviso 44', tone: 'ok' });
    expect(vibrate).toHaveBeenCalledTimes(45);
  });

  it('ignora un registro dañado', () => {
    window.localStorage.setItem('cashflow.mobile.notifications', '{');
    expect(listNotifications()).toEqual([]);
  });
});
