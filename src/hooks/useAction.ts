import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { playFeedback, primeFeedback } from '../utils/actionFeedback';
import {
  createActionController, type ActionControllerOptions, type ActionResult, type ActionSnapshot, type ActionState,
} from '../utils/actionRunner';

export type UseActionOptions = ActionControllerOptions;

/**
 * Un solo mecanismo de «feedback de acción»: idle → pending → success | error.
 * Ver `createActionController`: sin doble clic, sin cambios tras desmontar, sonido una vez, éxito temporal y error fijo.
 */
export function useAction(action: () => Promise<ActionResult> | ActionResult, options: UseActionOptions = {}) {
  const [snapshot, setSnapshot] = useState<ActionSnapshot>({ state: 'idle', message: null });
  const latest = useRef({ action, options });
  latest.current = { action, options };

  const controller = useMemo(() => createActionController({
    getAction: () => latest.current.action,
    getOptions: () => latest.current.options,
    onChange: setSnapshot,
    prime: primeFeedback,
    play: playFeedback,
  }), []);

  useEffect(() => {
    controller.mount();
    return () => controller.dispose();
  }, [controller]);

  const run = useCallback(() => controller.run(), [controller]);
  const reset = useCallback(() => controller.reset(), [controller]);
  return { state: snapshot.state as ActionState, message: snapshot.message, run, reset };
}
