import { ActionButton } from '../ui/ActionButton';
import { useCallback, useEffect, useState } from 'react';
import { scheduleUiRefresh } from '../../utils/accessibility';
import { syncCycle } from '../../services/driveSync.service';
import { countUnsent, PRODUCTS_CHANGED } from '../../services/mobileApp.service';
import { loadSyncState, SYNC_STATE_CHANGED } from '../../utils/driveSync';
import { isMobileApp } from '../../utils/mobileMode';
import { loadRelayState, relayLinked, RELAY_STATE_CHANGED } from '../../utils/relayState';
import { relayAlerts, type SyncAlert } from '../../utils/syncAlerts';
import { LinkCodeForm } from './LinkCodeForm';

/** Alertas actuales del celular (vinculación y relé). Se recalculan con cada cambio y cada 30 s. */
export function useSyncAlerts(): SyncAlert[] {
  const [unsent, setUnsent] = useState(0);
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => {
    setTick(value => value + 1);
    if (!isMobileApp()) return;
    void countUnsent().then(setUnsent).catch(() => undefined);
  }, []);
  useEffect(() => {
    refresh();
    const stopRefresh = scheduleUiRefresh(refresh, 30_000);
    const events = [SYNC_STATE_CHANGED, RELAY_STATE_CHANGED, PRODUCTS_CHANGED, 'online', 'offline'];
    events.forEach(name => window.addEventListener(name, refresh));
    return () => {
      stopRefresh();
      events.forEach(name => window.removeEventListener(name, refresh));
    };
  }, [refresh]);
  void tick;
  if (!isMobileApp()) return [];
  return relayAlerts({
    relay: loadRelayState(), driveConnected: !!loadSyncState().folderUri, relayLinked: relayLinked(),
    unsent, online: navigator.onLine, now: Date.now(),
  });
}

/**
 * Aviso visible y persistente: si el celular no está vinculado o el envío falla, lo dice con un botón directo.
 * No bloquea nada: vender sigue funcionando y todo queda guardado en el celular.
 */
export function SyncAlerts() {
  const alerts = useSyncAlerts();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  if (alerts.length === 0) return null;
  const needsLink = alerts.some(alert => alert.action === 'link' || alert.action === 'relink');
  return (
    <div className="sync-alerts" role="region" aria-label="Avisos de sincronización">
      {alerts.map(alert => (
        <section key={alert.id} className={`sync-alert sync-alert--${alert.tone}`} role="alert">
          <p>{alert.text}</p>
          {alert.action === 'sync' && (
            <ActionButton
              className="sync-alert__action"
              label="Enviar ahora"
              pendingLabel="Enviando…"
              feedbackOptions={{ onPendingChange: setBusy }}
              disabled={busy}
              onAction={async () => {
                const { upload } = await syncCycle(true);
                const sent = upload?.uploaded.length ?? 0;
                return sent > 0 ? `Enviado: ${sent} archivo(s).` : 'Sin novedades: no había nada por enviar.';
              }}
            />
          )}
          {(alert.action === 'link' || alert.action === 'relink') && !open && (
            <button type="button" className="sync-alert__action" onClick={() => setOpen(true)}>
              {alert.action === 'link' ? 'Pegar mi código de vinculación' : 'Volver a vincular'}
            </button>
          )}
        </section>
      ))}
      {needsLink && open && (
        <section className="sync-alert">
          <LinkCodeForm onLinked={() => setOpen(false)} />
        </section>
      )}
    </div>
  );
}
