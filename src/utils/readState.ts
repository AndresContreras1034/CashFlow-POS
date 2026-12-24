/**
 * Estado de una lectura de apoyo (contadores, avisos): cargando, con valor, o fallida.
 * Evita que un fallo se vea como «0» (que parece «todo bien»): al fallar se conserva el último valor y se avisa.
 */
export type ReadState<T> =
  | { status: 'loading'; last: T | null }
  | { status: 'ok'; value: T }
  | { status: 'error'; last: T | null; message: string };

export const loadingRead = <T,>(last: T | null = null): ReadState<T> => ({ status: 'loading', last });
export const okRead = <T,>(value: T): ReadState<T> => ({ status: 'ok', value });
export const failedRead = <T,>(previous: ReadState<T>, cause: unknown): ReadState<T> => ({
  status: 'error',
  last: lastValue(previous),
  message: cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : 'Error desconocido',
});

/** El último valor bueno que se conoce (si lo hay), también durante una recarga o tras un fallo. */
export function lastValue<T>(state: ReadState<T>): T | null {
  return state.status === 'ok' ? state.value : state.last;
}

export const READ_ERROR_TEXT = 'No se pudo leer';

/** Texto corto para un contador: el valor, «…» mientras carga por primera vez, o «?» si falló y no hay valor previo. */
export function counterText(state: ReadState<number>): string {
  const last = lastValue(state);
  if (state.status === 'error') return last === null ? '?' : `${last}?`;
  return last === null ? '…' : String(last);
}
