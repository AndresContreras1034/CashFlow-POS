import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BATTERY_SAVER_KEY, FONT_SCALE_KEY, SUN_MODE_KEY, SAVER_REFRESH_FACTOR,
  applyAccessibility, getBatterySaver, getFontScale, getSunMode, refreshInterval,
  scheduleUiRefresh, setBatterySaver, setFontScale, setSunMode,
} from './accessibility';

const store = new Map<string, string>();
const g = globalThis as unknown as Record<string, unknown>;

function fakeRoot() {
  const props = new Map<string, string>();
  const classes = new Set<string>();
  return {
    props, classes,
    style: { setProperty: (k: string, v: string) => { props.set(k, v); }, removeProperty: (k: string) => { props.delete(k); } },
    classList: { toggle: (c: string, on: boolean) => { if (on) classes.add(c); else classes.delete(c); } },
  } as unknown as HTMLElement & { props: Map<string, string>; classes: Set<string> };
}

beforeEach(() => {
  store.clear();
  g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } };
});
afterEach(() => { delete g.localStorage; vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('preferencias de accesibilidad', () => {
  it('valores por defecto: letra normal, sin modo sol, sin ahorro', () => {
    expect(getFontScale()).toBe('normal');
    expect(getSunMode()).toBe(false);
    expect(getBatterySaver()).toBe(false);
  });

  it('guarda y lee cada preferencia', () => {
    setFontScale('xlarge'); setSunMode(true); setBatterySaver(true);
    expect(store.get(FONT_SCALE_KEY)).toBe('"xlarge"');
    expect(store.get(SUN_MODE_KEY)).toBe('true');
    expect(store.get(BATTERY_SAVER_KEY)).toBe('true');
    expect(getFontScale()).toBe('xlarge');
    expect(getSunMode()).toBe(true);
    expect(getBatterySaver()).toBe(true);
  });

  it('un valor guardado inválido vuelve al predeterminado', () => {
    store.set(FONT_SCALE_KEY, '"gigante"');
    store.set(SUN_MODE_KEY, '"si"');
    store.set(BATTERY_SAVER_KEY, '{');
    expect(getFontScale()).toBe('normal');
    expect(getSunMode()).toBe(false);
    expect(getBatterySaver()).toBe(false);
  });

  it('aplica tamaño y clases en la raíz; Normal limpia las variables', () => {
    const root = fakeRoot();
    applyAccessibility({ fontScale: 'large', sun: true, saver: false }, root);
    expect(root.props.get('font-size')).toBe('115%');
    expect(root.props.get('--ui-font-scale')).toBe('1.15');
    expect(root.classes.has('mobile-sun')).toBe(true);
    expect(root.classes.has('mobile-saver')).toBe(false);
    applyAccessibility({ fontScale: 'xlarge', sun: false, saver: true }, root);
    expect(root.props.get('font-size')).toBe('130%');
    expect(root.classes.has('mobile-sun')).toBe(false);
    expect(root.classes.has('mobile-saver')).toBe(true);
    applyAccessibility({ fontScale: 'normal', sun: false, saver: false }, root);
    expect(root.props.has('font-size')).toBe(false);
    expect(root.props.has('--ui-font-scale')).toBe(false);
  });

  it('el intervalo de refresco se espacia solo con ahorro de batería', () => {
    expect(refreshInterval(60_000)).toBe(60_000);
    setBatterySaver(true);
    expect(refreshInterval(60_000)).toBe(60_000 * SAVER_REFRESH_FACTOR);
  });

  it('scheduleUiRefresh sigue el ahorro en vivo y se limpia', () => {
    vi.useFakeTimers();
    const events = new Map<string, Set<() => void>>();
    vi.stubGlobal('addEventListener', (n: string, f: () => void) => { (events.get(n) ?? events.set(n, new Set()).get(n)!).add(f); });
    vi.stubGlobal('removeEventListener', (n: string, f: () => void) => { events.get(n)?.delete(f); });
    vi.stubGlobal('dispatchEvent', (e: Event) => { events.get(e.type)?.forEach(f => f()); return true; });
    const run = vi.fn();
    const stop = scheduleUiRefresh(run, 1000);
    vi.advanceTimersByTime(4000);
    expect(run).toHaveBeenCalledTimes(4);
    run.mockClear();
    setBatterySaver(true);
    vi.advanceTimersByTime(4000);
    expect(run).toHaveBeenCalledTimes(1);
    stop();
    run.mockClear();
    vi.advanceTimersByTime(20_000);
    expect(run).not.toHaveBeenCalled();
    expect(events.get('cashflow:accessibility')?.size ?? 0).toBe(0);
  });

  it('con ahorro de batería el aviso de éxito no vibra pero el de error sí', async () => {
    const vibrate = vi.fn();
    vi.stubGlobal('navigator', { vibrate });
    const { playFeedback } = await import('./actionFeedback');
    setBatterySaver(true);
    playFeedback('success');
    expect(vibrate).not.toHaveBeenCalled();
    playFeedback('error');
    expect(vibrate).toHaveBeenCalledTimes(1);
    setBatterySaver(false);
    playFeedback('success');
    expect(vibrate).toHaveBeenCalledTimes(2);
  });
});
