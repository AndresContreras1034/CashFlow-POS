import { useEffect, useState } from 'react';
import { isMobileApp } from '../../utils/mobileMode';
import { AGENDA_CHANGED, getAgenda } from '../../services/mobileApp.service';
import { getWorkerProfile } from '../../utils/workerProfile';
import { useCapabilities } from '../../hooks/useCapabilities';
import { useColombiaDay } from '../../hooks/useColombiaDay';
import { effectiveRole } from '../../utils/effectiveRole';
import type { Agenda, DayRole } from '../../utils/agenda';

/**
 * Rol de HOY (día de Colombia, se actualiza solo a medianoche). Sin agenda = `undefined` (vendedor, como siempre).
 * Con la capacidad `rolePerDay` apagada o sin `dayRoles` es el `role` de la agenda de siempre.
 */
export function useTodayRole(): DayRole | undefined {
  const [agenda, setAgenda] = useState<Agenda | undefined>(undefined);
  const capabilities = useCapabilities();
  const day = useColombiaDay();
  useEffect(() => {
    if (!isMobileApp()) return undefined;
    let cancelled = false;
    const load = () => void getAgenda(getWorkerProfile().id)
      .then(stored => { if (!cancelled) setAgenda(stored?.agenda); })
      .catch(() => { /* sin agenda legible se queda como vendedor */ });
    load();
    globalThis.addEventListener(AGENDA_CHANGED, load);
    return () => { cancelled = true; globalThis.removeEventListener(AGENDA_CHANGED, load); };
  }, []);
  return agenda ? effectiveRole(agenda, day, capabilities.rolePerDay) : undefined;
}
