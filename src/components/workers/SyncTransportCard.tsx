import { askConfirm } from '../../utils/askConfirm';
import { useCallback, useEffect, useState } from 'react';
import { connectRelay, forgetRelay, relayIsConfigured, setTransport, testRelayConnection } from '../../services/relaySync.service';
import { syncCycle } from '../../services/driveSync.service';
import { loadQueue, loadSyncState, SYNC_STATE_CHANGED } from '../../utils/driveSync';
import { isMobileApp } from '../../utils/mobileMode';
import { ActionButton } from '../ui/ActionButton';
import type { ActionResult } from '../../utils/actionRunner';
import { loadRelayState, RELAY_STATE_CHANGED, relayLinked, type Transport } from '../../utils/relayState';
import { workdayKeyFingerprint } from '../../utils/signedWorkday';
import { relayAlerts } from '../../utils/syncAlerts';
import { LinkCodeForm } from './LinkCodeForm';
import { useSyncAlerts } from './SyncAlerts';
import { tapSyncTitle, useAdvancedSync } from './advancedSync';

const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString('es-CO', { dateStyle: 'medium', timeStyle: 'short' }) : 'Nunca';

const LABELS: Record<Transport, string> = { both: 'Drive + Relé', drive: 'Drive', relay: 'Relé' };

/** «Sincronización»: por dónde viaja la información (Drive, relé o ambos), su estado y vincular con un código. */
export function SyncTransportCard() {
  const [state, setState] = useState(loadRelayState);
  const [pending, setPending] = useState(() => loadQueue().length);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [url, setUrl] = useState('');
  const [code, setCode] = useState('');
  const [fingerprint, setFingerprint] = useState<string | null>(null);
  const [showCode, setShowCode] = useState(false);
  const alerts = useSyncAlerts();
  const advanced = useAdvancedSync();

  const reload = useCallback(() => {
    setState(loadRelayState());
    setPending(loadQueue().length);
  }, []);
  useEffect(() => {
    globalThis.addEventListener(RELAY_STATE_CHANGED, reload);
    globalThis.addEventListener(SYNC_STATE_CHANGED, reload);
    return () => {
      globalThis.removeEventListener(RELAY_STATE_CHANGED, reload);
      globalThis.removeEventListener(SYNC_STATE_CHANGED, reload);
    };
  }, [reload]);
  // La huella ya no hace falta para vincular: se muestra solo como dato.
  useEffect(() => {
    if (!isMobileApp()) return;
    void workdayKeyFingerprint().then(setFingerprint).catch(() => undefined);
  }, []);

  // Cada botón muestra su propio resultado; `busy` solo evita pulsar otro botón de la tarjeta a la vez.
  const act = (action: () => Promise<ActionResult>) => async () => {
    try {
      return await action();
    } finally {
      reload();
    }
  };
  const track = { onPendingChange: setBusy };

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
        <h2 onClick={tapSyncTitle}>Sincronización</h2>
        {advanced && <span>{label}</span>}
      </div>
      {texts.filter(alert => alert.id !== 'unlinked').map(alert => (
        <p key={alert.id} className={`worker-portal-message${alert.tone === 'bad' ? ' worker-portal-message--error' : ''}`} role={alert.tone === 'bad' ? 'alert' : 'status'}>{alert.text}</p>
      ))}
      {!advanced && (
        <>
          <p>{stopped ? 'Este celular dejó de estar conectado.'
            : configured || driveConnected ? 'Este celular está conectado. Todo se envía y se recibe solo.'
              : 'Este celular no está conectado todavía.'}</p>
          {(configured || driveConnected) && (
            <ul className="worker-portal-sync-status">
              <li>Pendientes por enviar: {pending}</li>
              {configured && !driveConnected && state.lastError && <li role="alert">{state.lastError}</li>}
            </ul>
          )}
          {(configured || driveConnected) && !stopped && (
            <ActionButton
              className="worker-portal-primary"
              label="Sincronizar ahora"
              pendingLabel="Sincronizando…"
              disabled={busy}
              feedbackOptions={track}
              onAction={act(async () => {
                const { upload } = await syncCycle(true);
                if (upload?.failed.length) return { message: `No se pudo enviar todo: ${upload.failed[0].error} Queda guardado y se reintenta solo.`, failed: true };
                const sent = upload?.uploaded.length ?? 0;
                return sent > 0 ? `Sincronizado: ${sent} envío(s) nuevo(s).` : 'Sincronizado. No había nada pendiente por enviar.';
              })}
            />
          )}
        </>
      )}
      {/* El PC puede pedir un código nuevo aunque el celular se crea vinculado (jornada rechazada). */}
      {!stopped && (configured || driveConnected) && !showCode && (
        <button type="button" className="worker-portal-file" onClick={() => {
          void askConfirm('Este celular ya está conectado. Pega un código nuevo solo si te lo pidió el administrador.', 'Continuar')
            .then(ok => { if (ok) setShowCode(true); });
        }}>Pegar un código nuevo</button>
      )}
      {((!configured && (advanced || !driveConnected)) || stopped || showCode) && (
        <LinkCodeForm
          title={stopped ? 'Pega aquí un código de vinculación nuevo' : 'Pega aquí tu código de vinculación'}
          cta={stopped ? 'Volver a vincular' : 'Vincular este celular'}
        />
      )}
      {showCode && !stopped && (
        <button type="button" className="worker-portal-file" onClick={() => setShowCode(false)}>Cancelar</button>
      )}
      {advanced && <p>
        {configured
          ? <>Relé vinculado: <strong>{host}</strong>{state.workerName ? <> · trabajador <strong>{state.workerName}</strong></> : null}.</>
          : driveConnected ? 'Se envía y se recibe por Drive (lo habitual).' : 'Este celular no está vinculado todavía.'}
      </p>}
      {advanced && configured && (
        <>
          <div role="group" aria-label="Por dónde viaja la información" className="worker-portal-transport-choice">
            {(['both', 'drive', 'relay'] as const).map(option => (
              <ActionButton
                key={option}
                className={state.transport === option ? 'worker-portal-primary' : 'worker-portal-file'}
                aria-pressed={state.transport === option}
                label={option === 'both' ? 'Ambos' : LABELS[option]}
                disabled={busy}
                feedbackOptions={track}
                inlineMessage={false}
                onAction={act(async () => {
                  setTransport(option);
                  const text = option === 'both' ? 'Se envía y se recibe por Drive y por el relé a la vez.'
                    : option === 'drive' ? 'Ahora solo Drive. Lo pendiente se enviará por Drive.' : 'Ahora solo el relé. Lo pendiente se enviará por el relé.';
                  setNotice(text);
                  return text;
                })}
              />
            ))}
          </div>
          {notice && <p className="worker-portal-message" role="status">{notice}</p>}
          <ul className="worker-portal-sync-status">
            <li>Transporte: {LABELS[state.transport]}</li>
            <li>Último envío al relé: {when(state.lastSendAt)}</li>
            <li>Última revisión de novedades: {when(state.lastPullAt)}</li>
            <li>Pendientes por enviar: {pending}</li>
            {state.storeKind === 'memory' && <li role="alert">El relé guarda en memoria y olvida todo al reiniciar; avisa al administrador.</li>}
            {state.lastError && <li role="alert">Último aviso: {state.lastError}</li>}
          </ul>
          <ActionButton
            className="worker-portal-file"
            label="Probar conexión"
            pendingLabel="Probando…"
            disabled={busy}
            feedbackOptions={track}
            onAction={act(async () => {
              const result = await testRelayConnection();
              return { message: result.message, failed: result.ok === false };
            })}
          />
          {!stopped && state.transport !== 'drive' && (
            <ActionButton
              className="worker-portal-file"
              label="Sincronizar ahora"
              pendingLabel="Sincronizando…"
              disabled={busy}
              feedbackOptions={track}
              onAction={act(async () => {
                const { upload } = await syncCycle(true);
                const sent = upload?.uploaded.length ?? 0;
                return sent > 0 ? `Sincronizado: ${sent} envío(s) nuevo(s).` : 'Sincronizado. Sin novedades: no había nada pendiente por enviar.';
              })}
            />
          )}
          <ActionButton
            className="worker-portal-file"
            label="Olvidar el relé"
            pendingLabel="Olvidando…"
            disabled={busy}
            feedbackOptions={track}
            onAction={act(async () => { setTransport('drive'); forgetRelay(); return 'Relé olvidado en este celular. Lo pendiente se conserva.'; })}
          />
        </>
      )}
      {advanced && <details>
        <summary>Vincular con un código de alta de 8 letras</summary>
        <label>
          <span>Dirección del relé (https://…)</span>
          <input type="url" autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="https://mi-rele.onrender.com" value={url} onChange={event => setUrl(event.target.value)} />
        </label>
        <label>
          <span>Código de alta (lo da el PC)</span>
          <input type="text" autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={12} placeholder="7K4M-Q9XD" value={code} onChange={event => setCode(event.target.value)} />
        </label>
        <ActionButton
          className="worker-portal-primary"
          label="Vincular"
          pendingLabel="Vinculando…"
          disabled={busy || url.trim() === '' || code.trim() === ''}
          feedbackOptions={track}
          onAction={act(async () => {
            await connectRelay(url, code);
            setCode('');
            await syncCycle(true);
            return 'Vinculado. Se envía por Drive y por el relé.';
          })}
        />
      </details>}
      {advanced && fingerprint && <p className="worker-portal-hint">Huella de este celular (solo como dato; ya no hace falta compararla): {fingerprint}</p>}
    </section>
  );
}
