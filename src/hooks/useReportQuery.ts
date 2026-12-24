import { useCallback, useEffect, useRef, useState } from 'react';
import { loadReport, readCachedReport } from '../services/reportCache';

export interface ReportQuery<T> {
  data: T | null;
  loading: boolean;
  error: string | null;
  /** Vuelve a pedir esta consulta saltándose la caché (botón «Reintentar»). */
  reload: () => void;
}

interface State<T> { key: string | null; data: T | null; loading: boolean; error: string | null }

export function messageFromError(error: unknown): string {
  return error instanceof Error ? error.message : typeof error === 'string' ? error : 'Error desconocido';
}

/**
 * Pide un reporte SOLO cuando se monta quien lo usa, con caché por clave y sin que una respuesta
 * lenta de una clave anterior pise a la actual. `key === null` = no pedir nada.
 * `keepPrevious`: mientras llega la nueva respuesta se siguen mostrando los datos anteriores.
 */
export function useReportQuery<T>(
  key: string | null,
  fetcher: () => Promise<T>,
  options: { keepPrevious?: boolean; errorText?: (cause: unknown) => string } = {},
): ReportQuery<T> {
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const forceRef = useRef(false);
  const [reloadCount, setReloadCount] = useState(0);
  const [state, setState] = useState<State<T>>(() => {
    const cached = key === null ? undefined : readCachedReport<T>(key);
    return { key, data: cached ?? null, loading: key !== null && cached === undefined, error: null };
  });

  useEffect(() => {
    if (key === null) return undefined;
    const force = forceRef.current;
    forceRef.current = false;
    const cached = force ? undefined : readCachedReport<T>(key);
    if (cached !== undefined) {
      setState({ key, data: cached, loading: false, error: null });
      return undefined;
    }
    let active = true;
    setState(previous => ({
      key,
      data: optionsRef.current.keepPrevious ? previous.data : null,
      loading: true,
      error: null,
    }));
    loadReport(key, () => fetcherRef.current(), { force })
      .then(data => {
        if (active) setState({ key, data, loading: false, error: null });
      })
      .catch(cause => {
        if (!active) return;
        const text = optionsRef.current.errorText?.(cause) ?? messageFromError(cause);
        setState({ key, data: null, loading: false, error: text });
      });
    return () => {
      active = false;
    };
  }, [key, reloadCount]);

  const reload = useCallback(() => {
    forceRef.current = true;
    setReloadCount(value => value + 1);
  }, []);

  if (key === null) return { data: null, loading: false, error: null, reload };
  if (state.key !== key) {
    // Entre el cambio de clave y el efecto: nunca se muestra el resultado de otra clave como si fuera esta.
    const cached = readCachedReport<T>(key);
    if (cached !== undefined) return { data: cached, loading: false, error: null, reload };
    return {
      data: options.keepPrevious ? state.data : null,
      loading: true,
      error: null,
      reload,
    };
  }
  return { data: state.data, loading: state.loading, error: state.error, reload };
}

/** Segundos transcurridos mientras algo carga (0 al empezar); para avisar «Calculando… N s». */
export function useElapsedSeconds(active = true): number {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!active) { setSeconds(0); return undefined; }
    const startedAt = Date.now();
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - startedAt) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return seconds;
}
