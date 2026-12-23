import { useCallback, useEffect, useState } from 'react';
import { ACTIVITY_EVENT, AGENDA_CHANGED, getAgenda } from '../services/mobileApp.service';
import { routeStoreIds } from '../utils/routeOrder';
import { colombiaDay } from '../utils/liveDay';
import { isMobileApp } from '../utils/mobileMode';

/** Tiendas de la ruta de HOY en el orden de la agenda (`position`). Sin agenda = [] y todo queda como antes. */
export function useRouteOrder(workerId: string): readonly string[] {
  const [ids, setIds] = useState<readonly string[]>([]);
  const load = useCallback(() => {
    getAgenda(workerId)
      .then(stored => {
        const next = routeStoreIds(stored?.agenda, colombiaDay(Date.now()));
        // Misma ruta = mismo arreglo: no se redibuja la lista sin necesidad.
        setIds(current => (current.length === next.length && current.every((id, index) => id === next[index]) ? current : next));
      })
      .catch(() => { /* El orden es una ayuda; sin él se usa el de siempre. */ });
  }, [workerId]);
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
