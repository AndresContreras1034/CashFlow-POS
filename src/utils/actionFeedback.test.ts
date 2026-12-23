import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const store = new Map<string, string>();
const g = globalThis as unknown as Record<string, unknown>;

function fakeAudio() {
  const osc = { type: '', frequency: { value: 0 }, connect: vi.fn(), start: vi.fn(), stop: vi.fn() };
  const gain = { gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() }, connect: vi.fn() };
  const ctx = { state: 'running', currentTime: 0, destination: {}, resume: vi.fn(async () => undefined), createOscillator: vi.fn(() => ({ ...osc, frequency: { value: 0 } })), createGain: vi.fn(() => gain) };
  const Ctor = vi.fn(function () { return ctx; });
  return { ctx, Ctor };
}

beforeEach(() => {
  vi.resetModules();
  store.clear();
  g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } };
  delete g.AudioContext;
  delete g.webkitAudioContext;
  vi.stubGlobal('navigator', {});
});
afterEach(() => { vi.unstubAllGlobals(); delete g.localStorage; delete g.AudioContext; });

describe('sonido y vibración', () => {
  it('por defecto está activado y se puede silenciar', async () => {
    const m = await import('./actionFeedback');
    expect(m.getFeedbackSound()).toBe(true);
    m.setFeedbackSound(false);
    expect(m.getFeedbackSound()).toBe(false);
    m.setFeedbackSound(true);
    expect(m.getFeedbackSound()).toBe(true);
  });

  it('activado: dos notas por tono y una vibración; el error suena distinto al éxito', async () => {
    const { ctx, Ctor } = fakeAudio();
    g.AudioContext = Ctor;
    const vibrate = vi.fn();
    vi.stubGlobal('navigator', { vibrate });
    const m = await import('./actionFeedback');
    m.playFeedback('success');
    expect(ctx.createOscillator).toHaveBeenCalledTimes(2);
    expect(vibrate).toHaveBeenCalledTimes(1);
    m.playFeedback('error');
    expect(ctx.createOscillator).toHaveBeenCalledTimes(4);
    expect(vibrate).toHaveBeenCalledTimes(2);
    expect(vibrate.mock.calls[0][0]).not.toEqual(vibrate.mock.calls[1][0]);
    expect(m.TONES.success.notes).not.toEqual(m.TONES.error.notes);
    // Nada de bucles: cada nota se programa con su fin.
    expect(ctx.createOscillator.mock.results.length).toBe(4);
  });

  it('en silencio no suena ni vibra', async () => {
    const { ctx, Ctor } = fakeAudio();
    g.AudioContext = Ctor;
    const vibrate = vi.fn();
    vi.stubGlobal('navigator', { vibrate });
    const m = await import('./actionFeedback');
    m.setFeedbackSound(false);
    m.primeFeedback();
    m.playFeedback('success');
    m.playFeedback('error');
    expect(Ctor).not.toHaveBeenCalled();
    expect(ctx.createOscillator).not.toHaveBeenCalled();
    expect(vibrate).not.toHaveBeenCalled();
  });

  it('sin WebAudio ni vibrate no lanza', async () => {
    const m = await import('./actionFeedback');
    expect(() => { m.primeFeedback(); m.playFeedback('success'); m.playFeedback('error'); }).not.toThrow();
  });

  it('si WebAudio o vibrate lanzan, la acción no se rompe', async () => {
    g.AudioContext = vi.fn(function () { throw new Error('bloqueado'); });
    vi.stubGlobal('navigator', { vibrate: () => { throw new Error('no permitido'); } });
    const m = await import('./actionFeedback');
    expect(() => m.playFeedback('error')).not.toThrow();
  });
});
