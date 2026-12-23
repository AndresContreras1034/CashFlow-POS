import { readStored, writeStored } from './mobileStorage';

/** Dónde va la barra de navegación del celular. */
export type NavMode = 'bottom' | 'side';

export const NAV_MODE_KEY = 'cashflow.mobile.navMode';
const CHANGE_EVENT = 'cashflow:nav-mode';

/** Cualquier valor ausente o desconocido es la barra inferior de siempre. */
export function parseNavMode(value: unknown): NavMode {
  return value === 'side' ? 'side' : 'bottom';
}

export function getNavMode(): NavMode {
  return parseNavMode(readStored<string>(NAV_MODE_KEY));
}

export function setNavMode(mode: NavMode): void {
  writeStored(NAV_MODE_KEY, mode);
  globalThis.dispatchEvent?.(new Event(CHANGE_EVENT));
}

/** Avisa de cambios hechos en esta pestaña (el evento `storage` solo llega de otras). */
export function subscribeNavMode(listener: () => void): () => void {
  globalThis.addEventListener?.(CHANGE_EVENT, listener);
  globalThis.addEventListener?.('storage', listener);
  return () => {
    globalThis.removeEventListener?.(CHANGE_EVENT, listener);
    globalThis.removeEventListener?.('storage', listener);
  };
}
