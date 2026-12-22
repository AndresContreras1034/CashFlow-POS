import { useEffect, useState } from 'react';
import { isMobileApp } from '../../utils/mobileMode';
import { AGENDA_CHANGED, getAgenda } from '../../services/mobileApp.service';
import { getWorkerProfile } from '../../utils/workerProfile';
import type { AgendaRole } from '../../utils/agenda';

/** Rol de la agenda publicada por la oficina; sin agenda es undefined (se comporta como vendedor, como siempre). */
export function useAgendaRole(): AgendaRole | undefined {
  const [role, setRole] = useState<AgendaRole | undefined>(undefined);
  useEffect(() => {
    if (!isMobileApp()) return undefined;
    let cancelled = false;
    const load = () => void getAgenda(getWorkerProfile().id)
      .then(stored => { if (!cancelled) setRole(stored?.agenda.role); })
      .catch(() => { /* sin agenda legible se queda como vendedor */ });
    load();
    globalThis.addEventListener(AGENDA_CHANGED, load);
    return () => { cancelled = true; globalThis.removeEventListener(AGENDA_CHANGED, load); };
  }, []);
  return role;
}
