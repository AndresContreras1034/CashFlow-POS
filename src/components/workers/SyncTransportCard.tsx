import { useCallback, useEffect, useState } from 'react';
import { connectRelay, forgetRelay, relayIsConfigured, setTransport, testRelayConnection } from '../../services/relaySync.service';
import { syncCycle } from '../../services/driveSync.service';
import { errorMessage } from '../../utils/audit';
import { loadQueue, loadSyncState } from '../../utils/driveSync';
import { isMobileApp } from '../../utils/mobileMode';
import { loadRelayState, RELAY_STATE_CHANGED, relayLinked, type Transport } from '../../utils/relayState';
import { workdayKeyFingerprint } from '../../utils/signedWorkday';
import { relayAlerts } from '../../utils/syncAlerts';
import { LinkCodeForm } from './LinkCodeForm';
import { useSyncAlerts } from './SyncAlerts';

const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString('es-CO', { dateStyle: 'medium', timeStyle: 'short' }) : 'Nunca';

const LABELS: Record<Transport, string> = { both: 'Drive + Relé', drive: 'Drive', relay: 'Relé' };

/** «Sincronización»: por dónde viaja la información (Drive, relé o ambos), su estado y vincular con un código. */
export function SyncTransportCard() {
  const [state, setState] = useState(loadRelayState);
  const [pending, setPending] = useState(() => loadQueue().length);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [url, setUrl] = useState('');
  const [code, setCode] = useState('');
  const [fingerprint, setFingerprint] = useState<string | null>(null);
  const alerts = useSyncAlerts();

  const reload = useCallback(() => {
    setState(loadRelayState());
    setPending(loadQueue().length);
  }, []);
  useEffect(() => {
    globalThis.addEventListener(RELAY_STATE_CHANGED, reload);
    return () => globalThis.removeEventListener(RELAY_STATE_CHANGED, reload);
  }, [reload]);
  // La huella ya no hace falta para vincular: se muestra solo como dato.
  useEffect(() => {
    if (!isMobileApp()) return;
    void workdayKeyFingerprint().then(setFingerprint).catch(() => undefined);
  }, []);

  const run = async (action: () => Promise<string | null>) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      setNotice(await action());
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      reload();
      setBusy(false);
    }
  };

  if (!isMobileApp()) return null;
  const configured = relayIsConfigured();
  const stopped = configured && (state.revoked || state.needsRelink);
  const host = state.baseUrl ? state.baseUrl.replace(/^https?:\/\//, '') : null;
  const driveConnected = !!loadSyncState().folderUri;
  const label = configured ? LABELS[state.transport] : 'Drive';
  // Las mismas alertas del aviso de arriba, en texto, para que Ajustes diga lo mismo.
  const texts = alerts.length > 0 ? alerts : relayAlerts({ relay: state, driveConnected, relayLinked: relayLinked(), unsent: pending, online: navigator.onLine, now: Date.now() });

  return (
    <section className="worker-portal-card worker-portal-transfer">
      <div className="worker-portal-section-heading">
        <h2>Sincronización</h2>
        <span>{label}</span>
      </div>
      {error && <p className="worker-portal-message worker-portal-message--error" role="alert">{error}</p>}
      {notice && <p className="worker-portal-message" role="status">{notice}</p>}
      {texts.filter(alert => alert.id !== 'unlinked').map(alert => (
        <p key={alert.id} className={`worker-portal-message${alert.tone === 'bad' ? ' worker-portal-message--error' : ''}`} role={alert.tone === 'bad' ? 'alert' : 'status'}>{alert.text}</p>
      ))}
      {(!configured || stopped) && (
        <LinkCodeForm
          title={stopped ? 'Pega aquí un código de vinculación nuevo' : 'Pega aquí tu código de vinculación'}
          cta={stopped ? 'Volver a vincular' : 'Vincular este celular'}
        />
      )}
      <p>
        {configured
          ? <>Relé vinculado: <strong>{host}</strong>{state.workerName ? <> · trabajador <strong>{state.workerName}</strong></> : null}.</>
          : driveConnected ? 'Se envía y se recibe por Drive (lo habitual).' : 'Este celular no está vinculado todavía.'}
      </p>
      {configured && (
        <>
          <div role="group" aria-label="Por dónde viaja la información" className="worker-portal-transport-choice">
            {(['both', 'drive', 'relay'] as const).map(option => (
              <button
                key={option}
                type="button"
                className={state.transport === option ? 'worker-portal-primary' : 'worker-portal-file'}
                aria-pressed={state.transport === option}
                disabled={busy}
                onClick={() => void run(async () => {
                  setTransport(option);
                  return option === 'both' ? 'Se envía y se recibe por Drive y por el relé a la vez.'
                    : option === 'drive' ? 'Ahora solo Drive. Lo pendiente se enviará por Drive.' : 'Ahora solo el relé. Lo pendiente se enviará por el relé.';
                })}
              >
                {option === 'both' ? 'Ambos' : LABELS[option]}
              </button>
            ))}
          </div>
          <ul className="worker-portal-sync-status">
            <li>Transporte: {LABELS[state.transport]}</li>
            <li>Último envío al relé: {when(state.lastSendAt)}</li>
            <li>Última revisión de novedades: {when(state.lastPullAt)}</li>
            <li>Pendientes por enviar: {pending}</li>
            {state.storeKind === 'memory' && <li role="alert">El relé guarda en memoria y olvida todo al reiniciar; avisa al administrador.</li>}
            {state.lastError && <li role="alert">Último aviso: {state.lastError}</li>}
          </ul>
          <button type="button" className="worker-portal-file" disabled={busy} onClick={() => void run(async () => (await testRelayConnection()).message)}>
            Probar conexión
          </button>
          {!stopped && state.transport !== 'drive' && (
            <button
              type="button"
              className="worker-portal-file"
              disabled={busy}
              onClick={() => void run(async () => {
                const { upload } = await syncCycle(true);
                return `Sincronizado: ${upload?.uploaded.length ?? 0} envío(s) nuevo(s).`;
              })}
            >
              Sincronizar ahora
            </button>
          )}
          <button
            type="button"
            className="worker-portal-file"
            disabled={busy}
            onClick={() => void run(async () => { setTransport('drive'); forgetRelay(); return 'Relé olvidado en este celular. Lo pendiente se conserva.'; })}
          >
            Olvidar el relé
          </button>
        </>
      )}
      <details>
        <summary>Vincular con un código de alta de 8 letras</summary>
        <label>
          <span>Dirección del relé (https://…)</span>
          <input type="url" autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="https://mi-rele.onrender.com" value={url} onChange={event => setUrl(event.target.value)} />
        </label>
        <label>
          <span>Código de alta (lo da el PC)</span>
          <input type="text" autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={12} placeholder="7K4M-Q9XD" value={code} onChange={event => setCode(event.target.value)} />
        </label>
        <button
          type="button"
          className="worker-portal-primary"
          disabled={busy || url.trim() === '' || code.trim() === ''}
          onClick={() => void run(async () => {
            await connectRelay(url, code);
            setCode('');
            await syncCycle(true);
            return 'Vinculado. Se envía por Drive y por el relé.';
          })}
        >
          Vincular
        </button>
      </details>
      {fingerprint && <p className="worker-portal-hint">Huella de este celular (solo como dato; ya no hace falta compararla): {fingerprint}</p>}
    </section>
  );
}
