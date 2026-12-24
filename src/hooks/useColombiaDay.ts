import { useEffect, useState } from 'react';
import { colombiaDay } from '../utils/liveDay';

/** Cada cuánto se revisa si cambió el día (medianoche de Colombia) sin recargar la pantalla. */
const DAY_CHECK_MS = 30_000;

/** Día de Colombia que se refresca solo al cambiar (también al volver a la app). */
export function useColombiaDay(): string {
  const [day, setDay] = useState(() => colombiaDay(Date.now()));
  useEffect(() => {
    const check = () => setDay(colombiaDay(Date.now()));
    const timer = setInterval(check, DAY_CHECK_MS);
    document.addEventListener('visibilitychange', check);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', check); };
  }, []);
  return day;
}
