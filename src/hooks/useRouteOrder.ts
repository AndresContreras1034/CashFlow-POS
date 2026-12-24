import { useCallback, useEffect, useState } from 'react';
import { ACTIVITY_EVENT, AGENDA_CHANGED, getAgenda } from '../services/mobileApp.service';
import { routeStoreIds } from '../utils/routeOrder';
import { colombiaDay } from '../utils/liveDay';
import { isMobileApp } from '../utils/mobileMode';
import { useColombiaDay } from './useColombiaDay';

/** Tiendas de la ruta de HOY en el orden de la agenda (`position`). Sin agenda = [] y todo queda como antes. */
export function useRouteOrder(workerId: string): readonly string[] {
  const [ids, setIds] = useState<readonly string[]>([]);
  // Al cambiar el día (medianoche de Colombia) se vuelve a leer la agenda: toca otra ruta.
  const day = useColombiaDay();
  const load = useCallback(() => {
    getAgenda(workerId)
      .then(stored => {
        const next = routeStoreIds(stored?.agenda, colombiaDay(Date.now()));
        // Misma ruta = mismo arreglo: no se redibuja la lista sin necesidad.
        setIds(current => (current.length === next.length && current.every((id, index) => id === next[index]) ? current : next));
      })
      .catch(() => { /* El orden es una ayuda; sin él se usa el de siempre. */ });
    // `day` solo fuerza la relectura al cambiar de día.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workerId, day]);
  useEffect(() => {
    if (!isMobileApp()) return undefined;
    load();
    globalThis.addEventListener(AGENDA_CHANGED, load);
    globalThis.addEventListener(ACTIVITY_EVENT, load);
    return () => {
      globalThis.removeEventListener(AGENDA_CHANGED, load);
      globalThis.removeEventListener(ACTIVITY_EVENT, load);
    };
  }, [load]);
  return ids;
}
