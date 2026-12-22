import { readStored, removeStored, writeStored } from './mobileStorage';

const KEY = 'cashflow.agenda.status';

/** Último problema al leer `agenda.json` del PC (null si la última lectura salió bien). */
export const loadAgendaStatus = (): { error: string; at: string } | null => readStored<{ error: string; at: string }>(KEY);

export function saveAgendaStatus(error: string | null): void {
  if (error) writeStored(KEY, { error, at: new Date().toISOString() });
  else removeStored(KEY);
}
