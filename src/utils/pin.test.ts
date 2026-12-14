import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearPin, hasPin, savePin, verifyPin } from './pin';

beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
  });
});

describe('PIN del celular', () => {
  it('solo acepta el PIN guardado y no lo guarda en claro', async () => {
    expect(hasPin()).toBe(false);
    await savePin('4821');
    expect(hasPin()).toBe(true);
    expect(localStorage.getItem('cashflow.mobile.pin')).not.toContain('4821');
    expect(await verifyPin('4821')).toBe(true);
    expect(await verifyPin('1284')).toBe(false);
  });

  it('rechaza lo que no son cuatro números y se puede borrar', async () => {
    await expect(savePin('12a4')).rejects.toThrow();
    await savePin('0000');
    clearPin();
    expect(hasPin()).toBe(false);
    expect(await verifyPin('0000')).toBe(false);
  });
});
