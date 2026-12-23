import { useCallback, useEffect, useRef, useState } from 'react';
import {
  createActionRunner,
  type ActionResult,
  type ActionRunner,
  type ActionRunnerOptions,
  type ActionSnapshot,
} from '../utils/actionRunner';

export type { ActionResult, ActionRunnerOptions, ActionState } from '../utils/actionRunner';

/**
 * Feedback único para acciones asíncronas: idle → pending → success | error.
 * `run(fn)` ejecuta `fn`; lo que devuelva (texto) es el resultado que se muestra.
 * Si `fn` lanza, se muestra el motivo y NO desaparece solo.
 */
export function useAction(defaults: ActionRunnerOptions = {}) {
  const [snapshot, setSnapshot] = useState<ActionSnapshot>({ state: 'idle', message: null });
  const defaultsRef = useRef(defaults);
  defaultsRef.current = defaults;
  const runnerRef = useRef<ActionRunner | null>(null);

  useEffect(() => {
    const runner = createActionRunner(setSnapshot, {});
    runnerRef.current = runner;
    return () => {
      runner.dispose();
      runnerRef.current = null;
    };
  }, []);

  const run = useCallback(
    (fn: () => Promise<ActionResult> | ActionResult, options?: ActionRunnerOptions): Promise<boolean> =>
      runnerRef.current?.run(fn, { ...defaultsRef.current, ...options }) ?? Promise.resolve(false),
    [],
  );
  const reset = useCallback(() => runnerRef.current?.reset(), []);

  return { state: snapshot.state, message: snapshot.message, pending: snapshot.state === 'pending', run, reset };
}
