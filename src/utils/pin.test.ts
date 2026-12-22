import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearPin, hasPin, lockMsFor, pinLockRemaining, savePin, verifyPin } from './pin';

beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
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

describe('bloqueo por intentos fallidos', () => {
  const fail = async (times: number) => { for (let i = 0; i < times; i += 1) await verifyPin('0000'); };

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(1_000_000);
    await savePin('4821');
  });
  afterEach(() => vi.useRealTimers());

  it('escalona la espera', () => {
    expect([4, 5, 7, 8, 9, 10, 20].map(lockMsFor)).toEqual([0, 30_000, 30_000, 300_000, 300_000, 900_000, 900_000]);
  });

  it('bloquea al quinto fallo y el PIN correcto no entra durante el bloqueo', async () => {
    await fail(4);
    expect(pinLockRemaining()).toBe(0);
    await fail(1);
    expect(pinLockRemaining()).toBe(30_000);
    expect(await verifyPin('4821')).toBe(false);
    vi.setSystemTime(1_000_000 + 30_001);
    expect(pinLockRemaining()).toBe(0);
    expect(await verifyPin('4821')).toBe(true);
  });

  it('sube a 5 minutos al octavo fallo', async () => {
    await fail(5);
    for (let i = 1; i <= 3; i += 1) {
      vi.setSystemTime(1_000_000 + i * 40_000);
      await fail(1);
    }
    expect(pinLockRemaining()).toBe(300_000);
  });

  it('persiste tras recargar (solo depende del almacenamiento)', async () => {
    await fail(5);
    vi.resetModules();
    const fresh = await import('./pin');
    expect(fresh.pinLockRemaining()).toBe(30_000);
  });

  it('si el reloj retrocede no espera más que la duración del bloqueo', async () => {
    await fail(5);
    vi.setSystemTime(1_000_000 - 3_600_000);
    expect(pinLockRemaining()).toBe(30_000);
  });

  it('acertar reinicia el contador', async () => {
    await fail(4);
    expect(await verifyPin('4821')).toBe(true);
    await fail(4);
    expect(pinLockRemaining()).toBe(0);
  });

  it('restablecer el PIN reinicia el contador', async () => {
    await fail(5);
    clearPin();
    await savePin('1111');
    expect(pinLockRemaining()).toBe(0);
    expect(await verifyPin('1111')).toBe(true);
  });
});
