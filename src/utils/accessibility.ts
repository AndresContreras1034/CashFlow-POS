import { readStored, writeStored } from './mobileStorage';

/**
 * Accesibilidad y uso al sol del vendedor: tamaño de letra, modo sol (alto contraste) y ahorro de batería.
 * Todo se guarda solo en este celular (localStorage) y no viaja en ningún JSON.
 * El tamaño se aplica como `font-size` (porcentaje) en <html>: todo el CSS de texto del celular usa rem,
 * así que solo cambia el texto (igual que el selector de letra del PC).
 */
export const FONT_SCALES = [
  { id: 'normal', name: 'Normal', value: 1 },
  { id: 'large', name: 'Grande', value: 1.15 },
  { id: 'xlarge', name: 'Muy grande', value: 1.3 },
] as const;
export type FontScaleId = (typeof FONT_SCALES)[number]['id'];

export const FONT_SCALE_KEY = 'cashflow.mobile.fontScale';
export const SUN_MODE_KEY = 'cashflow.mobile.sunMode';
export const BATTERY_SAVER_KEY = 'cashflow.mobile.batterySaver';
export const PREFS_CHANGED = 'cashflow:accessibility';

export const DEFAULT_FONT_SCALE: FontScaleId = 'normal';
/** Con ahorro de batería los refrescos periódicos de la pantalla se espacian este número de veces. */
export const SAVER_REFRESH_FACTOR = 4;
/** Lo que cambia el ahorro de batería, en una línea (se muestra en Ajustes). */
export const BATTERY_SAVER_EXPLAIN =
  'Quita animaciones y el sonido/vibración de «listo», y refresca los datos de la pantalla 4 veces menos seguido. No cambia el envío de ventas, la cola de sincronización ni ninguna cuenta.';
export const SUN_MODE_EXPLAIN = 'Letras negras, bordes marcados y botones principales más grandes y gruesos, para leer con sol.';

export const isFontScale = (value: unknown): value is FontScaleId => FONT_SCALES.some(s => s.id === value);

export const getFontScale = (): FontScaleId => {
  const saved = readStored<unknown>(FONT_SCALE_KEY);
  return isFontScale(saved) ? saved : DEFAULT_FONT_SCALE;
};
export const getSunMode = (): boolean => readStored<unknown>(SUN_MODE_KEY) === true;
export const getBatterySaver = (): boolean => readStored<unknown>(BATTERY_SAVER_KEY) === true;

/** Aplica las preferencias a <html>: tamaño (%, variable `--ui-font-scale`) y clases `mobile-sun` / `mobile-saver`. */
export function applyAccessibility(
  prefs: { fontScale: FontScaleId; sun: boolean; saver: boolean } = { fontScale: getFontScale(), sun: getSunMode(), saver: getBatterySaver() },
  root: HTMLElement | undefined = globalThis.document?.documentElement,
): void {
  if (!root) return;
  const value = FONT_SCALES.find(s => s.id === prefs.fontScale)?.value ?? 1;
  if (value === 1) {
    root.style.removeProperty('font-size');
    root.style.removeProperty('--ui-font-scale');
  } else {
    root.style.setProperty('font-size', `${Math.round(value * 100)}%`);
    root.style.setProperty('--ui-font-scale', String(value));
  }
  root.classList.toggle('mobile-sun', prefs.sun);
  root.classList.toggle('mobile-saver', prefs.saver);
}

const notify = () => {
  applyAccessibility();
  globalThis.dispatchEvent?.(new Event(PREFS_CHANGED));
};

export function setFontScale(scale: FontScaleId): void {
  writeStored(FONT_SCALE_KEY, scale);
  notify();
}
export function setSunMode(on: boolean): void {
  writeStored(SUN_MODE_KEY, on);
  notify();
}
export function setBatterySaver(on: boolean): void {
  writeStored(BATTERY_SAVER_KEY, on);
  notify();
}

export function subscribeAccessibility(listener: () => void): () => void {
  globalThis.addEventListener?.(PREFS_CHANGED, listener);
  globalThis.addEventListener?.('storage', listener);
  return () => {
    globalThis.removeEventListener?.(PREFS_CHANGED, listener);
    globalThis.removeEventListener?.('storage', listener);
  };
}

/** Intervalo de refresco de pantalla: el base, o espaciado si el ahorro de batería está activo. */
export const refreshInterval = (baseMs: number): number => (getBatterySaver() ? baseMs * SAVER_REFRESH_FACTOR : baseMs);

/**
 * Refresco periódico SOLO de la interfaz (nunca envío ni sincronización). Sigue el ahorro de batería en vivo:
 * con ahorro espacia el intervalo y no corre con la app oculta (al volver, refresca una vez). Devuelve la función de limpieza.
 */
export function scheduleUiRefresh(run: () => void, baseMs: number): () => void {
  let timer: ReturnType<typeof setInterval> | undefined;
  const doc = globalThis.document;
  const start = () => {
    if (timer !== undefined) clearInterval(timer);
    timer = setInterval(() => {
      if (getBatterySaver() && doc?.hidden) return;
      run();
    }, refreshInterval(baseMs));
  };
  const onVisible = () => { if (getBatterySaver() && doc && !doc.hidden) run(); };
  start();
  const unsubscribe = subscribeAccessibility(start);
  doc?.addEventListener?.('visibilitychange', onVisible);
  return () => {
    if (timer !== undefined) clearInterval(timer);
    unsubscribe();
    doc?.removeEventListener?.('visibilitychange', onVisible);
  };
}
