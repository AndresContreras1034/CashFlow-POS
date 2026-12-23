import { useCallback, useEffect, useState } from 'react';
import {
  listDeliveryResultRejections, resolveDeliveryResultRejection, type DeliveryResultRejection,
} from '../../services/deliveryResults.service';
import { ActionSpinner, ActionStatus } from '../ui/ActionButton';
import { useAction } from '../../hooks/useAction';
import { rejectionAdvice, resultStatusLabel } from '../../utils/deliveryResults';

const day = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

interface ViewProps {
  items: DeliveryResultRejection[];
  busyId?: number | null;
  onResolve?: (item: DeliveryResultRejection, note: string) => Promise<unknown> | void;
}

/** Vista pura (se prueba sin Tauri). */
export function DeliveryResultsView({ items, busyId = null, onResolve }: ViewProps) {
  const [resolving, setResolving] = useState<number | null>(null);
  const [note, setNote] = useState('');
  return (
    <section className="sync-card" aria-label="Resultados por resolver">
      <header>
        <div>
          <h2>Resultados por resolver</h2>
          <p>Entregas que el celular marcó y el PC no pudo guardar. El entregador ya las ve como enviadas: aquí se resuelven.</p>
        </div>
      </header>
      {items.length === 0 && <p>No hay resultados de entrega por resolver.</p>}
      <ul className="sync-list">
        {items.map(item => (
          <li key={item.id}>
            <div>
              <strong>
                {item.worker_name ?? item.worker_id} · {resultStatusLabel(item.status)}
                {item.sale_id !== null ? ` · venta #${item.sale_id}` : ''}
              </strong>
              <small>
                Recibido el {day(item.received_at)}
                {item.result_at ? ` · marcado el ${day(item.result_at)}` : ''}
              </small>
              <small className="sync-error">{item.reason}</small>
              <small className="sync-warning">{rejectionAdvice(item.reason)}</small>
              {resolving === item.id ? (
                <div className="sync-actions">
                  <input
                    className="form-input"
                    autoFocus
                    maxLength={200}
                    aria-label="Nota de la resolución"
                    placeholder="Qué se hizo (obligatorio)"
                    value={note}
                    onChange={event => setNote(event.target.value)}
                  />
                  <button
                    type="button"
                    className="workers-button action-btn"
                    disabled={busyId !== null || !note.trim()}
                    aria-busy={busyId === item.id}
                    onClick={() => void Promise.resolve(onResolve?.(item, note.trim()))
                      // Si falla, el editor y la nota se quedan para reintentar (el error lo muestra el padre).
                      .then(ok => { if (ok !== false) { setResolving(null); setNote(''); } })
                      .catch(() => undefined)}
                  >
                    {busyId === item.id && <ActionSpinner />}<span>{busyId === item.id ? 'Guardando…' : 'Dar por resuelto'}</span>
                  </button>
                  <button type="button" className="workers-button" onClick={() => setResolving(null)}>Cancelar</button>
                </div>
              ) : (
                <div className="sync-actions">
                  <button type="button" className="workers-button" disabled={busyId !== null} onClick={() => { setResolving(item.id); setNote(''); }}>
                    Dar por resuelto…
                  </button>
                </div>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

interface Props {
  /** Se llama tras resolver, para que el contador de la pestaña se actualice. */
  onChanged?: (open: number) => void;
}

export function UnresolvedDeliveryResults({ onChanged }: Props) {
  const act = useAction();
  const [items, setItems] = useState<DeliveryResultRejection[]>([]);
  const [busyId, setBusyId] = useState<number | null>(null);

  const reload = useCallback(async () => {
    const next = await listDeliveryResultRejections(false);
    setItems(next);
    onChanged?.(next.length);
  }, [onChanged]);
  useEffect(() => { void reload().catch(() => undefined); }, [reload]);

  const resolve = (item: DeliveryResultRejection, note: string) => {
    setBusyId(item.id);
    return act.run(async () => {
      await resolveDeliveryResultRejection(item.id, note);
      await reload();
      return 'Resultado resuelto. El celular lo verá marcado como resuelto en su próxima agenda.';
    }, { errorPrefix: 'No se pudo resolver' }).finally(() => setBusyId(null));
  };

  return (
    <>
      <ActionStatus state={act.state} message={act.message} banner />
      <DeliveryResultsView items={items} busyId={busyId} onResolve={resolve} />
    </>
  );
}
