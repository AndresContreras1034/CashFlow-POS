import { useCallback, useEffect, useState } from 'react';
import { runAutoImport, trustDevice, type BlockedWorkday } from '../../services/autoImport';
import { ActionSpinner, ActionStatus } from '../ui/ActionButton';
import { useAction } from '../../hooks/useAction';
import './AutoImport.css';

const EVERY_MS = 30_000;

/** Trae las jornadas de Drive cada 30 segundos y pregunta solo cuando no reconoce un celular. */
export function AutoImport() {
  const [blocked, setBlocked] = useState<BlockedWorkday[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const act = useAction();

  const check = useCallback(async () => {
    try {
      const result = await runAutoImport(false);
      setBlocked(result.blocked);
      if (result.saved > 0 || result.problems.length > 0) {
        setMessage(
          (result.saved > 0 ? `Llegaron ${result.saved} venta(s) del celular y ya están guardadas. ` : '')
          + result.problems.join(' · '),
        );
      }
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

  return (
    <>
      {act.state === 'error' && (
        <div className="auto-import auto-import--ask"><ActionStatus state={act.state} message={act.message} /></div>
      )}
      {blocked.map(item => (
        <div className="auto-import auto-import--ask" role="alert" key={item.exportId}>
          <span>
            <strong>{item.workerName}</strong> ({item.date.slice(8, 10)}/{item.date.slice(5, 7)}): {item.inspection.device_status === 'unpaired' ? 'celular nuevo sin vincular' : 'el celular no coincide con el vinculado'}
            {item.inspection.fingerprint ? ` · huella ${item.inspection.fingerprint}` : ''}. Acéptalo solo si es de tu vendedor.
          </span>
          {item.inspection.public_key ? (
            <button type="button" className="action-btn" disabled={busy} aria-busy={busy} onClick={() => void accept(item)}>
              {busy && <ActionSpinner />}<span>{busy ? 'Aceptando…' : 'Aceptar este celular'}</span>
            </button>
          ) : <span>{item.inspection.message}</span>}
        </div>
      ))}
      {message && (
        <div className="auto-import" role="status">
          <span>{message}</span>
          <button type="button" onClick={() => setMessage(null)}>Entendido</button>
        </div>
      )}
    </>
  );
}
