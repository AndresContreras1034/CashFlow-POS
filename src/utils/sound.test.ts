import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v); },
});

import { loadSoundsEnabled, playSound, playToastSound, resetSoundContextForTests, saveSoundsEnabled, TONES } from './sound';

const fakeAudio = () => {
  const created = { osc: 0, started: 0 };
  class Ctx {
    state = 'running'; currentTime = 0; destination = {};
    createOscillator() { created.osc++; return { type: '', frequency: { value: 0 }, connect() {}, start() { created.started++; }, stop() {} }; }
    createGain() { return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; }
    resume() { return Promise.resolve(); }
  }
  vi.stubGlobal('AudioContext', Ctx);
  return created;
};

describe('sound', () => {
  beforeEach(() => { store.clear(); resetSoundContextForTests(); vi.unstubAllGlobals(); vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } }); });

  it('por defecto activados; Silencio se guarda', () => {
    expect(loadSoundsEnabled()).toBe(true);
    saveSoundsEnabled(false);
    expect(loadSoundsEnabled()).toBe(false);
    saveSoundsEnabled(true);
    expect(loadSoundsEnabled()).toBe(true);
  });

  it('éxito y error son distintos y cortos (< 0,5 s en total)', () => {
    for (const kind of ['success', 'error'] as const) {
      const end = Math.max(...TONES[kind].map(t => t.start + t.dur));
      expect(end).toBeLessThan(0.5);
    }
    expect(TONES.success[0].freq).not.toBe(TONES.error[0].freq);
  });

  it('suena un tono por llamada (nunca en bucle)', () => {
    const created = fakeAudio();
    expect(playSound('success')).toBe(true);
    expect(created.started).toBe(TONES.success.length);
    expect(playSound('error')).toBe(true);
    expect(created.started).toBe(TONES.success.length + TONES.error.length);
  });

  it('aviso (toast): suena solo éxito/error y no repite si el botón acaba de sonar', () => {
    const created = fakeAudio();
    expect(playToastSound('info')).toBe(false);
    expect(playToastSound('warning')).toBe(false);
    expect(created.osc).toBe(0);
    expect(playToastSound('success')).toBe(true);
    expect(playToastSound('error')).toBe(false); // dentro de la ventana anti-duplicado
    expect(created.started).toBe(TONES.success.length);
  });

  it('silenciado no crea audio', () => {
    const created = fakeAudio();
    saveSoundsEnabled(false);
    expect(playSound('success')).toBe(false);
    expect(created.osc).toBe(0);
  });

  it('sin WebAudio o con falla no lanza', () => {
    expect(playSound('success')).toBe(false);
    vi.stubGlobal('AudioContext', class { constructor() { throw new Error('no'); } });
    expect(playSound('error')).toBe(false);
  });
});
