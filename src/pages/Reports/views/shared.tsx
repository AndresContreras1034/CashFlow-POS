import './views.css';
import { useEffect, useRef, useState } from 'react';
import { errorMessage } from '../../../utils/audit';

/** Pide sus datos al montarse; si tarda más de 2 s avisa que está calculando. */
export function useReport<T>(load: () => Promise<T>, deps: readonly unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [slow, setSlow] = useState(false);
  const request = useRef(0);
  useEffect(() => {
    const id = ++request.current;
    setError(null);
    setSlow(false);
    const timer = window.setTimeout(() => setSlow(true), 2000);
    load()
      .then(result => { if (id === request.current) setData(result); })
      .catch(cause => { if (id === request.current) setError(errorMessage(cause)); })
      .finally(() => window.clearTimeout(timer));
    return () => { request.current += 1; window.clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return { data, error, slow };
}

export const Waiting = ({ slow }: { slow: boolean }) => (
  <p role="status" aria-live="polite">{slow ? 'Calculando… la primera vez puede tardar unos segundos.' : 'Cargando…'}</p>
);

