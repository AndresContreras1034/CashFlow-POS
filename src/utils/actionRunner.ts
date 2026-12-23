import { errorMessage } from './audit';

export type ActionState = 'idle' | 'pending' | 'success' | 'error';

/** Lo que puede devolver una acción: un texto de resultado, o `{ failed: true }` para un fallo sin excepción. */
export type ActionResult = string | null | undefined | void | { message: string; failed?: boolean };

export type ActionSnapshot = { state: ActionState; message: string | null };

export const MIN_PENDING_MS = 500;
export const SUCCESS_VISIBLE_MS = 6000;

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/**
 * Ejecuta una acción con estados pending → success | error y una duración mínima visible
 * (para que se note aunque sea instantánea). No decide nada de negocio: solo mide y avisa.
 */
export async function runAction(
  action: () => Promise<ActionResult> | ActionResult,
  emit: (snapshot: ActionSnapshot) => void,
  options: { minMs?: number; successMessage?: string } = {},
): Promise<'success' | 'error'> {
  const minMs = options.minMs ?? MIN_PENDING_MS;
  const started = Date.now();
  emit({ state: 'pending', message: null });
  let outcome: ActionSnapshot;
  try {
    const result = await action();
    if (result && typeof result === 'object') {
      outcome = { state: result.failed ? 'error' : 'success', message: result.message };
    } else {
      outcome = { state: 'success', message: result || options.successMessage || 'Listo' };
    }
  } catch (cause) {
    outcome = { state: 'error', message: errorMessage(cause) || 'No se pudo completar la acción.' };
  }
  const rest = minMs - (Date.now() - started);
  if (rest > 0) await sleep(rest);
  emit(outcome);
  return outcome.state === 'error' ? 'error' : 'success';
}

export type ActionControllerOptions = {
  minMs?: number;
  successMs?: number;
  successMessage?: string;
  onPendingChange?: (pending: boolean) => void;
  silent?: boolean;
};

/**
 * Lógica de `useAction` sin React (se prueba sola): sin doble clic, sin avisar si ya se desmontó,
 * un sonido por resultado y el éxito se quita solo, el error no.
 */
export function createActionController(deps: {
  getAction: () => () => Promise<ActionResult> | ActionResult;
  getOptions: () => ActionControllerOptions;
  onChange: (snapshot: ActionSnapshot) => void;
  prime: () => void;
  play: (kind: 'success' | 'error') => void;
}) {
  let running = false;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const clear = () => { if (timer) { clearTimeout(timer); timer = null; } };

  const run = async (): Promise<'success' | 'error' | undefined> => {
    if (running || disposed) return undefined;
    running = true;
    clear();
    const options = deps.getOptions();
    if (!options.silent) deps.prime();
    options.onPendingChange?.(true);
    try {
      return await runAction(deps.getAction(), next => {
        if (disposed) return;
        deps.onChange(next);
        if (next.state === 'pending') return;
        if (!options.silent) deps.play(next.state === 'error' ? 'error' : 'success');
        if (next.state === 'success') {
          timer = setTimeout(() => { if (!disposed) deps.onChange({ state: 'idle', message: null }); }, options.successMs ?? SUCCESS_VISIBLE_MS);
        }
      }, { minMs: options.minMs, successMessage: options.successMessage });
    } finally {
      running = false;
      options.onPendingChange?.(false);
    }
  };

  return {
    run,
    reset: () => { clear(); if (!running && !disposed) deps.onChange({ state: 'idle', message: null }); },
    /** Se llama al montar (también en el doble montaje de StrictMode). */
    mount: () => { disposed = false; },
    dispose: () => { disposed = true; clear(); },
  };
}
