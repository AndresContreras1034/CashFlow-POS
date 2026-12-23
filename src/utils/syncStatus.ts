import type { SyncState } from './driveSync';

export type SyncTone = 'ok' | 'warn' | 'bad' | 'busy';

export interface SyncStatus {
  tone: SyncTone;
  text: string;
}

const DAY_MS = 86_400_000;
/** Con la app abierta se sincroniza cada 60 s (SYNC_EVERY_MS): pasado este margen ya no está al día. */
const STALE_MS = 15 * 60_000;

export const ago = (iso: string, now = Date.now()): string => {
  const minutes = Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000));
  if (minutes < 1) return 'ahora';
  if (minutes < 60) return `hace ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `hace ${hours} h` : `hace ${Math.floor(hours / 24)} d`;
};

/** Lo más importante primero: un solo renglón que diga qué pasa. */
export function syncStatus(
  state: SyncState,
  { online, busy, pending, now = Date.now() }: { online: boolean; busy: boolean; pending: number; now?: number },
): SyncStatus {
  const last = state.lastSyncOkAt ? ago(state.lastSyncOkAt, now) : 'nunca';
  const queued = pending > 0 ? ` · ${pending} por enviar` : '';
  if (!state.folderUri) return { tone: 'bad', text: 'Sin conectar con Drive' };
  if (!online) return { tone: 'bad', text: `Sin internet · última vez: ${last}${queued}` };
  if (busy) return { tone: 'busy', text: 'Sincronizando…' };
  if (state.notOnPc) return { tone: 'bad', text: 'El PC no reconoce este celular' };
  if (state.lastDownloadError || state.lastError || !state.lastSyncOkAt) {
    return { tone: 'bad', text: `Sin sincronizar · última vez: ${last}${queued}` };
  }
  if (state.lastInventoryProducts === 0) return { tone: 'warn', text: 'Inventario vacío: el PC no envió productos' };
  if (state.rejections.length > 0) return { tone: 'warn', text: `Rechazada por el PC: ${state.rejections.length === 1 ? 'una jornada' : `${state.rejections.length} jornadas`}` };
  if (pending > 0) return { tone: 'warn', text: `Sincronizado · ${last}${queued}` };
  const generated = state.lastInventoryGeneratedOn;
  // El PC publica al menos una vez al día: dos días sin novedad es raro.
  if (generated && now - Date.parse(`${generated}T00:00:00`) >= 2 * DAY_MS) {
    return { tone: 'warn', text: `Sincronizado · inventario del ${generated.slice(8, 10)}/${generated.slice(5, 7)}` };
  }
  if (now - Date.parse(state.lastSyncOkAt) > STALE_MS) return { tone: 'warn', text: `Última revisión: ${last}` };
  return { tone: 'ok', text: `Sincronizado · ${last}` };
}
