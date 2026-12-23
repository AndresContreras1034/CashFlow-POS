import { useEffect, useState } from 'react';
import { errorMessage } from '../../utils/audit';
import { scheduleUiRefresh } from '../../utils/accessibility';
import { syncCycle } from '../../services/driveSync.service';
import { loadQueue, loadSyncState, SYNC_STATE_CHANGED } from '../../utils/driveSync';
import { syncStatus } from '../../utils/syncStatus';
import { SAVED_LINE_PLURAL } from '../../utils/savedNotice';
import { loadRelayState, relayStatusLine, RELAY_STATE_CHANGED } from '../../utils/relayState';
import { driveOn, relayOn } from '../../utils/transport';
import './SyncDot.css';

/** Un renglón con punto de color sobre la sincronización; al tocarlo se sincroniza. */
export function SyncDot() {
  const [, setTick] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  useEffect(() => {
    const refresh = () => setTick(tick => tick + 1);
    const stopRefresh = scheduleUiRefresh(refresh, 30_000);
    const events = [SYNC_STATE_CHANGED, RELAY_STATE_CHANGED, 'online', 'offline'];
    events.forEach(name => window.addEventListener(name, refresh));
    return () => {
      stopRefresh();
      events.forEach(name => window.removeEventListener(name, refresh));
    };
  }, []);

  const flags = { online: navigator.onLine, busy, pending: loadQueue().length };
  // «Ambos»: se muestra lo peor de los dos caminos. Sin ninguno vinculado, lo dice claro.
  const rank = { bad: 3, warn: 2, busy: 1, ok: 0 } as const;
  const lines = [
    ...(relayOn() ? [relayStatusLine(loadRelayState(), flags)] : []),
    ...(driveOn() || !relayOn() ? [syncStatus(loadSyncState(), flags)] : []),
  ];
  const worst = lines.reduce((a, b) => (rank[b.tone] > rank[a.tone] ? b : a));
  const { tone, text } = !relayOn() && !driveOn()
    ? { tone: 'bad' as const, text: `Falta vincular${flags.pending > 0 ? ` · ${flags.pending} por enviar` : ''}` }
    : worst;
  const syncNow = () => {
    if (busy) return;
    setBusy(true);
    setFailure(null);
    void syncCycle(true)
      .catch((cause: unknown) => setFailure(`No se pudo sincronizar: ${errorMessage(cause) || 'error desconocido'}`))
      .finally(() => setBusy(false));
  };

  return (
    <>
      <button type="button" className={`sync-dot sync-dot--${tone}`} disabled={busy} onClick={syncNow} aria-live="polite">
        <span aria-hidden="true" />
        {text}
      </button>
      {failure && <p className="sync-dot__saved" role="alert">{failure}</p>}
      {flags.pending > 0 && <p className="sync-dot__saved">{SAVED_LINE_PLURAL}.</p>}
    </>
  );
}
