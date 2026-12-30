import { useCallback, useEffect, useState } from 'react';
import {
  connectDrive, forgetSyncFolder, linkPcWorker, listPcWorkerNames, resendRejected, syncCycle, pushLive, sendPending, scheduleSend, sendNow, pendingCounts, MAX_PC_REJECTIONS } from '../../services/driveSync.service';
import { ACTIVITY_EVENT } from '../../services/mobileApp.service';
import { SYNC_EVERY_MS } from '../../utils/advances';
import { loadQueue, loadSyncState, SYNC_STATE_CHANGED, uploadStatusText } from '../../utils/driveSync';
import { builtInDriveCode } from '../../utils/driveLink';
import { SEND_SCHEDULE_CHANGED, sendWaitText, type PendingCounts } from '../../utils/sendSchedule';
import { canSend } from '../../utils/transport';
import { isMobileApp } from '../../utils/mobileMode';
import { ActionButton } from '../ui/ActionButton';
import type { ActionResult } from '../../utils/actionRunner';
import { relayLinked } from '../../utils/relayState';
import { driveOn } from '../../utils/transport';
import { useAdvancedSync } from './advancedSync';

const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString('es-CO', { dateStyle: 'medium', timeStyle: 'short' }) : 'Nunca';

/**
 * Al abrir la app, al volver la red o a la app y cada 60 s (`SYNC_EVERY_MS`) mientras está abierta (es la señal de «en línea» del PC):
 * baja el inventario, sube lo pendiente e intercambia avances con los demás.
 */
export function useDriveSync(): void {
  useEffect(() => {
    if (!isMobileApp()) return undefined;
    const run = () => { void syncCycle().catch(() => undefined); };
    run();
    const timer = setInterval(run, SYNC_EVERY_MS);
    // Una venta o una visita se publica «en vivo» enseguida; la jornada se junta con las siguientes y sale tras 2 min sin
    // más actividad (R-04). `sendPending` en espera solo avisa las existencias a los demás celulares y sube lo ya sellado.
    const now = () => { void pushLive(); scheduleSend(); void sendPending(); };
    globalThis.addEventListener(ACTIVITY_EVENT, now);
    // Al pasar a segundo plano sale todo de inmediato: el sistema puede cerrar la app en cualquier momento.
    const onVisible = () => {
      if (document.visibilityState === 'visible') run();
      else void sendNow();
    };
    globalThis.addEventListener('online', run);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      globalThis.removeEventListener(ACTIVITY_EVENT, now);
      globalThis.removeEventListener('online', run);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);
}

/** «Carpeta de sincronización»: conectar con Drive, ver estado y cola, reintentar. */
export function SyncFolderCard({ version }: { version?: unknown }) {
  const [state, setState] = useState(loadSyncState);
  const [pending, setPending] = useState(() => loadQueue().length);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const advanced = useAdvancedSync();
  // Reloj para la cuenta regresiva «saldrán en N min»: solo corre mientras haya algo por enviar.
  const [now, setNow] = useState(() => Date.now());
  const [toSend, setToSend] = useState<PendingCounts | null>(null);
  const waiting = toSend ? sendWaitText(toSend, now) : null;
  const hasWaiting = waiting !== null;
  useEffect(() => {
    if (!isMobileApp()) return undefined;
    let cancelled = false;
    const load = () => { void pendingCounts().then(counts => { if (!cancelled) setToSend(counts); }).catch(() => undefined); };
    const tick = () => { setNow(Date.now()); load(); };
    load();
    globalThis.addEventListener(SEND_SCHEDULE_CHANGED, tick);
    globalThis.addEventListener(ACTIVITY_EVENT, load);
    globalThis.addEventListener(SYNC_STATE_CHANGED, load);
    const timer = hasWaiting ? setInterval(tick, 15_000) : null;
    return () => {
      cancelled = true;
      globalThis.removeEventListener(SEND_SCHEDULE_CHANGED, tick);
      globalThis.removeEventListener(ACTIVITY_EVENT, load);
      globalThis.removeEventListener(SYNC_STATE_CHANGED, load);
      if (timer) clearInterval(timer);
    };
  }, [hasWaiting, version]);

  const [code, setCode] = useState(builtInDriveCode);

  const [pcName, setPcName] = useState('');
  const [pcNames, setPcNames] = useState<string[]>([]);
  useEffect(() => {
    if (!state.notOnPc) return;
    // Sin la lista todavía se puede escribir el nombre.
    void listPcWorkerNames().then(setPcNames).catch(() => setPcNames([]));
  }, [state.notOnPc]);

  const upload = uploadStatusText(state, pending);

  const reload = useCallback(() => {
    setState(loadSyncState());
    setPending(loadQueue().length);
  }, []);
  useEffect(reload, [reload, version]);
  // La bajada corre en segundo plano: sin esto la tarjeta se quedaba en «Nunca».
  useEffect(() => {
    globalThis.addEventListener(SYNC_STATE_CHANGED, reload);
    return () => globalThis.removeEventListener(SYNC_STATE_CHANGED, reload);
  }, [reload]);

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

  // Sin los datos técnicos a la vista: solo lo que el tendero debe saber (errores) y, sin ninguna conexión, cómo conectar.
  const setupNeeded = !state.folderUri && !relayLinked();
  const emptyInventory = !!state.folderUri && state.lastInventoryProducts === 0;
  const problems = !!state.folderUri && !!(state.lastDownloadError || state.lastError || state.lastAdvanceError);
  if (!advanced && !setupNeeded && !emptyInventory && !problems && !state.notOnPc && state.rejections.length === 0 && !waiting) return null;

  return (
    <section className="worker-portal-card worker-portal-transfer">
      <div className="worker-portal-section-heading">
        <h2>{advanced ? 'Sincronización con Drive' : setupNeeded ? 'Primera conexión' : 'Avisos de envío'}</h2>
        {advanced && <span>Drive</span>}
      </div>
      {notice && !state.folderUri && <p className="worker-portal-message" role="status">{notice}</p>}
      {(waiting || canSend()) && (
        <>
          {waiting && <p className="worker-portal-message" role="status">{waiting}</p>}
          <ActionButton
            className="worker-portal-primary"
            label="Enviar ya"
            pendingLabel="Enviando…"
            disabled={busy || !canSend()}
            feedbackOptions={track}
            onAction={act(async () => {
              const sent = await sendNow();
              if (sent.offline) return { message: 'Falta conectar con Drive o el relé: tus ventas siguen guardadas aquí y saldrán al conectar.', failed: true };
              if (sent.error) return { message: `No se pudo enviar todo (${sent.error}). Queda guardado y se reintenta solo.`, failed: true };
              if (sent.sales === 0 && sent.uploaded === 0) return 'No había nada por enviar.';
              return `Enviado: ${sent.sales} venta(s) en ${sent.uploaded} archivo(s).${sent.queued > 0 ? ` ${sent.queued} sigue(n) en cola.` : ''}`;
            })}
          />
        </>
      )}
      {state.notOnPc && (
        <>
          <p className="worker-portal-message worker-portal-message--error" role="alert">
            El PC no tiene un vendedor con tu ID, por eso no te llegan tus tiendas. Escribe tu nombre completo, como aparece en el PC.
          </p>
          {pcNames.map(option => (
            <ActionButton
              key={option}
              className="worker-portal-primary"
              label={`Soy ${option}`}
              pendingLabel="Vinculando…"
              disabled={busy}
              feedbackOptions={track}
              onAction={act(async () => `Listo: ahora eres ${await linkPcWorker(option)}. Abre Tiendas para verlas.`)}
            />
          ))}
          <label>
            <span>Nombre en el PC</span>
            <input type="text" autoComplete="name" maxLength={100} value={pcName} onChange={event => setPcName(event.target.value)} />
          </label>
          <ActionButton
            className="worker-portal-primary"
            label="Usar este vendedor"
            pendingLabel="Vinculando…"
            disabled={busy || pcName.trim() === ''}
            feedbackOptions={track}
            onAction={act(async () => `Listo: ahora eres ${await linkPcWorker(pcName)}. Abre Tiendas para verlas.`)}
          />
        </>
      )}
      {state.rejections.map(item => {
        const times = state.rejectionTimes?.[item.exportId] ?? 1;
        return (
          <p key={item.exportId} className="worker-portal-message worker-portal-message--error" role="alert">
            <strong>El PC rechazó esta jornada (la del {item.day}{times > 1 ? `, ${times} veces` : ''}):</strong> {item.reason} {item.advice}
            {times >= MAX_PC_REJECTIONS && <> Ya no se reenvía: muestra este aviso al administrador.</>}
          </p>
        );
      })}
      {state.rejections.length > 0 && (
        <ActionButton
          className="worker-portal-primary"
          label="Reenviar"
          pendingLabel="Reenviando…"
          disabled={busy || state.rejections.every(item => (state.rejectionTimes?.[item.exportId] ?? 1) >= MAX_PC_REJECTIONS
            || (item.source === 'relay' && !driveOn()))}
          feedbackOptions={track}
          onAction={act(async () => {
            const sent = await resendRejected();
            return sent > 0
              ? `${sent} jornada(s) reenviada(s). El PC las volverá a revisar.`
              : { message: 'No se pudo reenviar todavía. Se reintentará.', failed: true };
          })}
        />
      )}
      {!advanced && state.folderUri && (
        <ul className="worker-portal-sync-status">
          {emptyInventory && <li role="alert">El inventario llegó vacío (0 productos): no hay nada para vender. Pide al administrador que publique el inventario desde el PC.</li>}
          {state.lastDownloadError && <li role="alert">No se pudo recibir el inventario: {state.lastDownloadError}</li>}
          {state.lastError && <li role="alert">No se pudo enviar: {state.lastError}</li>}
          {state.lastAdvanceError && <li role="alert">No se pudo sincronizar con los otros vendedores: {state.lastAdvanceError}</li>}
        </ul>
      )}
      {(advanced || setupNeeded) && <p>
        {state.folderUri
          ? <>Conectado: <strong>{state.folderName ?? 'carpeta elegida'}</strong></>
          : 'Sin conexión. Pega el código que te envió el administrador para enviar la jornada y recibir el inventario solo. El envío manual sigue disponible.'}
      </p>}
      {advanced && state.folderUri && (
        <ul className="worker-portal-sync-status">
          <li>Último guardado en Drive: {when(state.lastUploadAt)}{state.lastUploadFile ? ` (${state.lastUploadFile})` : ''}</li>
          <li>Última revisión de la carpeta: {when(state.lastDownloadAt)}</li>
          <li>
            Inventario aplicado: {state.lastInventoryName
              ? <>{state.lastInventoryName} · aplicado {when(state.lastInventoryAppliedAt)}{state.lastInventoryGeneratedOn ? ` · del ${state.lastInventoryGeneratedOn}` : ''}</>
              : 'ninguno todavía'}
          </li>
          {state.lastInventoryProducts != null && state.lastInventoryProducts > 0 && (
            <li>Productos recibidos: {state.lastInventoryProducts}</li>
          )}
          {state.lastInventoryProducts === 0 && (
            <li role="alert">El inventario llegó vacío (0 productos): no hay nada para vender. Pide al administrador que publique el inventario desde el PC.</li>
          )}
          {state.lastDownloadError && <li role="alert">No se pudo bajar el inventario: {state.lastDownloadError}</li>}
          <li>Pendientes por subir: {pending}</li>
          {upload && <li role="status">{upload.text}</li>}
          {upload?.hint && <li className="worker-portal-hint">{upload.hint}</li>}
          {state.lastError && <li role="alert">Último aviso: {state.lastError}</li>}
          {state.lastAdvanceError && <li role="alert">No se pudo sincronizar con los otros vendedores: {state.lastAdvanceError}</li>}
        </ul>
      )}
      {(advanced || setupNeeded) && !builtInDriveCode() && (
        <label>
          <span>Código de conexión</span>
          <input type="text" autoComplete="off" autoCapitalize="none" spellCheck={false} value={code} onChange={event => setCode(event.target.value)} />
        </label>
      )}
      {(advanced || setupNeeded) && <ActionButton
        className="worker-portal-file"
        label="Conectar con Drive"
        pendingLabel="Conectando…"
        disabled={busy || code.trim() === ''}
        feedbackOptions={track}
        onAction={act(async () => {
          await connectDrive(code);
          setCode(builtInDriveCode());
          await syncCycle(true);
          return 'Conectado y sincronizado.';
        })}
      />}
      {advanced && state.folderUri && (
        <>
          <ActionButton
            className="worker-portal-file"
            label="Sincronizar ahora"
            pendingLabel="Sincronizando…"
            disabled={busy}
            feedbackOptions={track}
            onAction={act(async () => {
              const { upload: up, download: down, others } = await syncCycle(true);
              const sent = up?.uploaded.length ?? 0;
              const inventory = {
                applied: down?.inventoryProducts === 0
                  ? ` ATENCIÓN: el inventario llegó vacío (0 productos). Pide al administrador que lo publique de nuevo.`
                  : ` Inventario nuevo aplicado (${down?.inventoryName}${down?.inventoryProducts == null ? '' : `, ${down.inventoryProducts} producto(s)`}).`,
                unchanged: ' El inventario ya era el más reciente de la carpeta.',
                missing: ' No hay inventario publicado en la carpeta.',
                error: ' No se pudo bajar el inventario (ver el aviso).',
              }[down?.inventory ?? 'missing'];
              return `${down?.inventory === 'applied' && down.inventoryProducts === 0 ? 'Sincronizado, pero SIN productos' : 'Sincronizado'}: ${sent} archivo(s) guardado(s) en Drive; llegarán al PC cuando Drive los suba.${inventory}${others ? ` Se restaron las ventas de ${others} vendedor(es) más.` : ''}`;
            })}
          />
          <ActionButton
            className="worker-portal-file"
            label="Desconectar"
            pendingLabel="Desconectando…"
            disabled={busy}
            feedbackOptions={track}
            onAction={act(async () => { await forgetSyncFolder(); setNotice('Conexión quitada.'); return 'Conexión quitada.'; })}
          />
        </>
      )}
    </section>
  );
}
