import { useCallback, useEffect, useState } from 'react';
import { connectRelay, forgetRelay, relayIsConfigured, relinkRelay, setTransport, testRelayConnection } from '../../services/relaySync.service';
import { syncCycle } from '../../services/driveSync.service';
import { errorMessage } from '../../utils/audit';
import { loadQueue } from '../../utils/driveSync';
import { isMobileApp } from '../../utils/mobileMode';
import { colombiaClock, loadRelayState, RELAY_STATE_CHANGED } from '../../utils/relayState';

const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString('es-CO', { dateStyle: 'medium', timeStyle: 'short' }) : 'Nunca';

/** «Sincronización»: por dónde viaja la información (Drive o relé), su estado y la prueba de conexión. Sin claves a la vista. */
export function SyncTransportCard() {
  const [state, setState] = useState(loadRelayState);
  const [pending, setPending] = useState(() => loadQueue().length);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [url, setUrl] = useState('');
  const [code, setCode] = useState('');

  const reload = useCallback(() => {
    setState(loadRelayState());
    setPending(loadQueue().length);
  }, []);
  useEffect(() => {
    globalThis.addEventListener(RELAY_STATE_CHANGED, reload);
    return () => globalThis.removeEventListener(RELAY_STATE_CHANGED, reload);
  }, [reload]);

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
  const usingRelay = state.active && configured;
  const host = state.baseUrl ? state.baseUrl.replace(/^https?:\/\//, '') : null;

  return (
    <section className="worker-portal-card worker-portal-transfer">
      <div className="worker-portal-section-heading">
        <h2>Sincronización</h2>
        <span>{usingRelay ? 'Relé' : 'Drive'}</span>
      </div>
      {error && <p className="worker-portal-message worker-portal-message--error" role="alert">{error}</p>}
      {notice && <p className="worker-portal-message" role="status">{notice}</p>}
      {configured && state.revoked && (
        <p className="worker-portal-message worker-portal-message--error" role="alert">
          El administrador desactivó este celular en el relé. No se envía nada, pero lo pendiente ({pending}) sigue guardado aquí.
        </p>
      )}
      {configured && state.needsRelink && (
        <p className="worker-portal-message worker-portal-message--error" role="alert">
          El relé ya no reconoce este celular. Pide un código nuevo al administrador y vincula de nuevo; lo pendiente ({pending}) se conserva.
        </p>
      )}
      {configured && state.pausedUntil > Date.now() && (
        <p className="worker-portal-message" role="status">
          El relé está en pausa por su cupo diario; se reanuda solo a las {colombiaClock(state.pausedUntil)} (hora de Colombia). Lo pendiente ({pending}) está guardado aquí.
        </p>
      )}
      {configured && (state.revoked || state.needsRelink) && (
        <>
          <label>
            <span>Código nuevo del administrador</span>
            <input type="text" autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={12} placeholder="7K4M-Q9XD" value={code} onChange={event => setCode(event.target.value)} />
          </label>
          <button
            type="button"
            className="worker-portal-primary"
            disabled={busy || code.trim() === ''}
            onClick={() => void run(async () => {
              await relinkRelay(code);
              setCode('');
              await syncCycle(true);
              return 'Vinculado de nuevo. Lo pendiente se enviará.';
            })}
          >
            Volver a vincular
          </button>
        </>
      )}
      <p>
        {usingRelay
          ? <>Se envía y se recibe por el relé: <strong>{host}</strong>.</>
          : 'Se envía y se recibe por Drive (lo habitual).'}
      </p>
      {configured && (
        <ul className="worker-portal-sync-status">
          <li>Transporte: {usingRelay ? 'Relé' : 'Drive (relé vinculado, sin usar)'}</li>
          <li>Último envío al relé: {when(state.lastSendAt)}</li>
          <li>Última revisión de novedades: {when(state.lastPullAt)}</li>
          <li>Pendientes por enviar: {pending}</li>
          {state.storeKind === 'memory' && <li role="alert">El relé guarda en memoria y olvida todo al reiniciar; avisa al administrador.</li>}
          {state.lastError && <li role="alert">Último aviso: {state.lastError}</li>}
        </ul>
      )}
      {configured && (
        <>
          <button
            type="button"
            className="worker-portal-file"
            disabled={busy}
            onClick={() => void run(async () => (await testRelayConnection()).message)}
          >
            Probar conexión
          </button>
          {usingRelay ? (
            <>
              <button
                type="button"
                className="worker-portal-file"
                disabled={busy}
                onClick={() => void run(async () => {
                  const { upload } = await syncCycle(true);
                  const sent = upload?.uploaded.length ?? 0;
                  return `Sincronizado: ${sent} envío(s) nuevo(s) al relé.`;
                })}
              >
                Sincronizar ahora
              </button>
              <button
                type="button"
                className="worker-portal-file"
                disabled={busy}
                onClick={() => void run(async () => { setTransport('drive'); return 'Ahora se usa Drive. Lo pendiente se enviará por Drive.'; })}
              >
                Volver a usar Drive
              </button>
            </>
          ) : (
            <button
              type="button"
              className="worker-portal-file"
              disabled={busy}
              onClick={() => void run(async () => { setTransport('relay'); return 'Ahora se usa el relé. Lo pendiente se enviará por el relé.'; })}
            >
              Usar el relé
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
        <summary>{configured ? 'Vincular con otro relé o con un código nuevo' : 'Usar el relé en lugar de Drive'}</summary>
        <label>
          <span>Dirección del relé (https://…)</span>
          <input type="url" autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="https://mi-rele.onrender.com" value={url} onChange={event => setUrl(event.target.value)} />
        </label>
        <label>
          <span>Código de alta (lo da el PC, vale unos minutos)</span>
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
            return 'Vinculado. Desde ahora se usa el relé.';
          })}
        >
          Vincular y usar el relé
        </button>
      </details>
    </section>
  );
}
