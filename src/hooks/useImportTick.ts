import { useEffect, useState } from 'react';
import { WORKDAYS_IMPORTED } from '../services/autoImport';

/**
 * Sube un contador cada vez que llegan ventas del celular. Sirve de `key` o de
 * dependencia para que una pantalla vuelva a pedir sus datos sin recargar la app.
 */
export function useImportTick(): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const onImported = () => setTick(value => value + 1);
    window.addEventListener(WORKDAYS_IMPORTED, onImported);
    return () => window.removeEventListener(WORKDAYS_IMPORTED, onImported);
  }, []);
  return tick;
}
