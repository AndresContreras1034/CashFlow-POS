import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  freshReception, mergeReception, parseReception, receptionLine, RECEPTION_STORAGE_KEY, totalsOf, type ReceptionEntry,
} from '../../utils/receptionSummary';
import { runAutoImport, trustDevice, type BlockedWorkday } from '../../services/autoImport';
import { ActionSpinner, ActionStatus } from '../ui/ActionButton';
import { useAction } from '../../hooks/useAction';
import './AutoImport.css';

const EVERY_MS = 30_000;
const VISIBLE_LINES = 3;
export const RECEPTION_DETAIL_PATH = '/workers?seccion=sync#registro-recepcion';

const readSaved = (): ReceptionEntry[] => {
  try { return freshReception(parseReception(globalThis.localStorage.getItem(RECEPTION_STORAGE_KEY))); } catch { return []; }
};
const writeSaved = (entries: ReceptionEntry[]) => {
  try {
    if (entries.length === 0) globalThis.localStorage.removeItem(RECEPTION_STORAGE_KEY);
    else globalThis.localStorage.setItem(RECEPTION_STORAGE_KEY, JSON.stringify(entries));
  } catch { /* sin almacenamiento: el resumen vive solo en esta sesión */ }
};

/**
 * Trae las jornadas de Drive cada 30 segundos y pregunta solo cuando no reconoce un celular.
 * `compact`: fuera de «Por hacer» solo se ve esa pregunta, en un renglón.
 */
export function AutoImport({ compact = false }: { compact?: boolean }) {
  const [blocked, setBlocked] = useState<BlockedWorkday[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [received, setReceived] = useState<ReceptionEntry[]>(readSaved);
  const act = useAction();
  const navigate = useNavigate();

  const check = useCallback(async () => {
    try {
      const result = await runAutoImport(false);
      setBlocked(result.blocked);
      // Acumulable durante un día: lo que llegó mientras nadie miraba sigue visible.
      const receivedAt = Date.now();
      setReceived(current => {
        const next = freshReception(mergeReception(current, result.received.map(entry => ({ ...entry, receivedAt }))));
        if (next.length === current.length && result.received.length === 0) return current;
        writeSaved(next);
        return next;
      });
      if (result.problems.length > 0) setMessage(result.problems.join(' · '));
    } catch {
      // Sin Drive configurado o sin permiso no hay nada que traer.
    }
  }, []);
  useEffect(() => {
    void check();
    const timer = window.setInterval(() => void check(), EVERY_MS);
    return () => window.clearInterval(timer);
  }, [check]);

  const accept = async (item: BlockedWorkday) => {
    setBusy(true);
    try {
      await act.run(async () => {
        await trustDevice(item.inspection, item.workerName);
        const done = `Celular de ${item.workerName} aceptado (huella ${item.inspection.fingerprint ?? '—'}). Sus jornadas se traen ahora.`;
        setMessage(done);
        await check();
        return done;
      }, { errorPrefix: 'No se pudo aceptar el celular' });
    } finally {
      setBusy(false);
    }
  };

  const dismissReceived = () => { setReceived([]); writeSaved([]); };
  const totals = totalsOf(received);

  return (
    <>
      {!compact && received.length > 0 && (
        <div className="auto-import auto-import--received" role="status" aria-label="Resumen de recepción">
          <div className="auto-import__body">
            <strong>Llegó del celular: {totals.imported} venta(s)</strong>
            {totals.unresolved > 0 ? ` · ${totals.unresolved} por resolver` : received.some(entry => entry.notes?.length) ? ' · guardado, con alertas' : ' · todo guardado'}
            <ul className="auto-import__lines">
              {received.slice(0, VISIBLE_LINES).map(entry => <li key={entry.key}>{receptionLine(entry)}</li>)}
              {received.length > VISIBLE_LINES && <li>y {received.length - VISIBLE_LINES} jornada(s) más</li>}
            </ul>
            {received.some(entry => entry.notes?.length) && (
              <details open>
                <summary>Revisa estas alertas</summary>
                <ul className="auto-import__lines">
                  {received.flatMap(entry => (entry.notes ?? []).map((note, index) =>
                    <li key={`${entry.key}-${index}`}>{entry.workerName}: {note}</li>))}
                </ul>
              </details>
            )}
          </div>
          <button type="button" onClick={() => navigate(RECEPTION_DETAIL_PATH)}>Ver detalle</button>
          <button type="button" onClick={dismissReceived}>Entendido</button>
        </div>
      )}
      {act.state === 'error' && (
        <div className="auto-import auto-import--ask"><ActionStatus state={act.state} message={act.message} /></div>
      )}
      {/* Un aviso por celular, aunque traiga varias jornadas. */}
      {[...new Map(blocked.map(item => [`${item.workerName}|${item.inspection.fingerprint}`, item])).values()].map(item => (
        <div className="auto-import auto-import--ask auto-import--device" role="alert" key={item.exportId}>
          <span>
            {item.inspection.device_status === 'unpaired' ? 'Celular nuevo' : 'Celular distinto'} de <strong>{item.workerName}</strong>
            {item.inspection.fingerprint ? ` · huella ${item.inspection.fingerprint}` : ''}. Acéptalo solo si es de tu vendedor.
          </span>
          {item.inspection.public_key ? (
            <button type="button" className="action-btn" disabled={busy} aria-busy={busy} onClick={() => void accept(item)}>
              {busy && <ActionSpinner />}<span>{busy ? 'Aceptando…' : 'Aceptar este celular'}</span>
            </button>
          ) : <span>{item.inspection.message}</span>}
        </div>
      ))}
      {!compact && message && (
        <div className="auto-import" role="status">
          <span>{message}</span>
          <button type="button" onClick={() => setMessage(null)}>Entendido</button>
        </div>
      )}
    </>
  );
}
