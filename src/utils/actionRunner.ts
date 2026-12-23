/**
 * Lógica pura (sin React) del feedback de acciones: idle → pending → success | error.
 * El hook `useAction` y el botón `ActionButton` la usan; así se prueba sin DOM.
 */
import { playSound } from './sound';

export type ActionState = 'idle' | 'pending' | 'success' | 'error';
/** Lo que devuelve una acción: el texto del RESULTADO (p. ej. «3 jornadas recibidas»), o nada. */
export type ActionResult = string | { message?: string; silent?: boolean } | void | null | undefined;

export interface ActionSnapshot {
  state: ActionState;
  message: string | null;
}

export interface ActionRunnerOptions {
  /** Tiempo mínimo en «pending» aunque la acción sea instantánea. */
  minPendingMs?: number;
  /** Cuánto se ve el éxito antes de desaparecer solo. El error NO desaparece solo. */
  successHideMs?: number;
  /** Texto de éxito cuando la acción no devuelve ninguno. */
  successMessage?: string;
  /** Prefijo del error: «No se pudo sincronizar». */
  errorPrefix?: string;
  /** Silencia el sonido de esta acción. */
  silent?: boolean;
  /** Para diálogos que se cierran al terminar bien: el sonido igual suena aunque el componente ya no exista. */
  soundOnUnmount?: boolean;
}

export const DEFAULT_MIN_PENDING_MS = 500;
export const DEFAULT_SUCCESS_HIDE_MS = 6000;

export const errorText = (cause: unknown): string => {
  if (cause instanceof Error) return cause.message;
  if (typeof cause === 'string') return cause;
  try {
    const json = JSON.stringify(cause);
    return json && json !== '{}' ? json : 'Error desconocido';
  } catch {
    return 'Error desconocido';
  }
};

const resultMessage = (result: ActionResult): string | null => {
  if (typeof result === 'string') return result.trim() || null;
  if (result && typeof result === 'object' && typeof result.message === 'string') return result.message.trim() || null;
  return null;
};

/** `{ message, silent: true }`: acción cancelada por el usuario (sin sonido de éxito). */
export const resultIsSilent = (result: ActionResult): boolean =>
  !!result && typeof result === 'object' && result.silent === true;

export const buildErrorMessage = (cause: unknown, prefix?: string): string => {
  const reason = errorText(cause).trim().replace(/[.\s]+$/, '');
  return `${prefix ? `${prefix}: ` : ''}${reason}. Puedes reintentar.`;
};

export interface ActionRunner {
  run(fn: () => Promise<ActionResult> | ActionResult, options?: ActionRunnerOptions): Promise<boolean>;
  reset(): void;
  /** Al desmontar: cancela temporizadores y no vuelve a avisar ni a sonar. */
  dispose(): void;
  snapshot(): ActionSnapshot;
}

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

export function createActionRunner(
  onChange: (snapshot: ActionSnapshot) => void,
  defaults: ActionRunnerOptions = {},
): ActionRunner {
  let current: ActionSnapshot = { state: 'idle', message: null };
  let disposed = false;
  let running = false;
  let hideTimer: ReturnType<typeof setTimeout> | null = null;
  let generation = 0;

  const set = (next: ActionSnapshot) => {
    current = next;
    if (!disposed) onChange(next);
  };
  const clearHide = () => {
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = null;
  };

  return {
    snapshot: () => current,
    reset() {
      clearHide();
      if (!running) set({ state: 'idle', message: null });
    },
    dispose() {
      disposed = true;
      generation += 1;
      clearHide();
    },
    async run(fn, options = {}) {
      // Sin doble clic: mientras hay una acción en curso, las demás se ignoran.
      if (running || disposed) return false;
      const opts = { ...defaults, ...options };
      const myGeneration = generation;
      running = true;
      clearHide();
      set({ state: 'pending', message: null });
      const started = Date.now();
      let ok = false;
      let quiet = false;
      let outcome: ActionSnapshot;
      try {
        const result = await fn();
        ok = true;
        quiet = resultIsSilent(result);
        outcome = { state: 'success', message: resultMessage(result) ?? opts.successMessage ?? 'Listo' };
      } catch (cause) {
        outcome = { state: 'error', message: buildErrorMessage(cause, opts.errorPrefix) };
      }
      const wait = (opts.minPendingMs ?? DEFAULT_MIN_PENDING_MS) - (Date.now() - started);
      if (wait > 0) await sleep(wait);
      running = false;
      if (disposed || myGeneration !== generation) {
        if (opts.soundOnUnmount && !opts.silent && !quiet) playSound(ok ? 'success' : 'error');
        return ok;
      }
      set(outcome);
      if (!opts.silent && !quiet) playSound(ok ? 'success' : 'error');
      if (ok) {
        hideTimer = setTimeout(() => {
          hideTimer = null;
          set({ state: 'idle', message: null });
        }, opts.successHideMs ?? DEFAULT_SUCCESS_HIDE_MS);
      }
      return ok;
    },
  };
}
