import { useCallback, useEffect, useRef, useState } from 'react';
import { failedRead, lastValue, loadingRead, okRead, type ReadState } from '../utils/readState';

/**
 * Lee un dato de apoyo con estado explícito (cargando / valor / error) y `retry`.
 * No cambia qué se consulta: solo deja de convertir un fallo en «nada».
 */
export function useRead<T>(read: () => Promise<T>, deps: ReadonlyArray<unknown> = []): { state: ReadState<T>; retry: () => void } {
  const [state, setState] = useState<ReadState<T>>(() => loadingRead<T>());
  const readRef = useRef(read);
  readRef.current = read;
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  const run = useCallback(() => {
    setState(previous => loadingRead(lastValue(previous)));
    readRef.current().then(
      value => { if (alive.current) setState(okRead(value)); },
      cause => { if (alive.current) setState(previous => failedRead(previous, cause)); },
    );
  }, []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { run(); }, deps);
  return { state, retry: run };
}
