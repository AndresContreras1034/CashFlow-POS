import { useEffect, useState } from 'react';
import { syncCycle } from '../../services/driveSync.service';
import { loadQueue, loadSyncState, SYNC_STATE_CHANGED } from '../../utils/driveSync';
import { syncStatus } from '../../utils/syncStatus';
import { loadRelayState, relayActive, relayStatusLine, RELAY_STATE_CHANGED } from '../../utils/relayState';
import './SyncDot.css';

/** Un renglón con punto de color sobre la sincronización; al tocarlo se sincroniza. */
export function SyncDot() {
  const [, setTick] = useState(0);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const refresh = () => setTick(tick => tick + 1);
    const timer = window.setInterval(refresh, 30_000);
    const events = [SYNC_STATE_CHANGED, RELAY_STATE_CHANGED, 'online', 'offline'];
    events.forEach(name => window.addEventListener(name, refresh));
    return () => {
      window.clearInterval(timer);
      events.forEach(name => window.removeEventListener(name, refresh));
    };
  }, []);

  const flags = { online: navigator.onLine, busy, pending: loadQueue().length };
  const { tone, text } = relayActive() ? relayStatusLine(loadRelayState(), flags) : syncStatus(loadSyncState(), flags);
  const syncNow = () => {
    setBusy(true);
    void syncCycle(true).catch(() => undefined).finally(() => setBusy(false));
  };

  return (
    <button type="button" className={`sync-dot sync-dot--${tone}`} disabled={busy} onClick={syncNow} aria-live="polite">
      <span aria-hidden="true" />
      {text}
    </button>
  );
}
