import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { ActionButton } from '../../components/ui/ActionButton';
import { EmptyState } from '../../components/ui/EmptyState';
import { useSettings } from '../../context/AppContext';
import { useTodoInbox } from '../../hooks/useTodoInbox';
import { todayInTimeZone } from '../../utils/debts';
import {
  buildTodoRows, countText, totalTodo, TODO_DEFINITIONS,
  type TodoCounts, type TodoDetails, type TodoKey, type TodoTruncated,
} from '../../utils/todoInbox';
import './PorHacer.css';

/** Vista pura (se prueba sin Tauri). */
export function TodoInboxView({ counts, truncated = {}, details = {}, failed = [], loaded, updatedAt }: {
  counts: TodoCounts;
  truncated?: TodoTruncated;
  details?: TodoDetails;
  failed?: TodoKey[];
  loaded: boolean;
  updatedAt?: number | null;
}) {
  const rows = buildTodoRows(counts, truncated, details);
  const total = totalTodo(counts);
  const failedTitles = TODO_DEFINITIONS.filter(def => failed.includes(def.key)).map(def => def.title);
  return (
    <>
      {!loaded && <p role="status" className="por-hacer-note">Revisando lo pendiente…</p>}
      {loaded && rows.length === 0 && (
        <EmptyState title="Todo al día" text="No hay nada esperando tu decisión. Esta lista se actualiza sola cada 30 segundos." />
      )}
      {loaded && total > 0 && (
        <p className="por-hacer-total" role="status">
          {total === 1 ? 'Hay 1 cosa esperando tu atención.' : `Hay ${total.toLocaleString('es-CO')} cosas esperando tu atención.`}
        </p>
      )}
      {failedTitles.length > 0 && (
        <p className="por-hacer-warn" role="alert">
          No se pudo consultar: {failedTitles.join('; ')}. Lo que se muestra puede estar incompleto.
        </p>
      )}
      {rows.length > 0 && (
        <ul className="por-hacer-list">
          {rows.map(row => (
            <li key={row.key} className={`por-hacer-row${row.urgent ? ' por-hacer-row--urgent' : ''}`}>
              <span className={`por-hacer-count${row.count === null ? ' por-hacer-count--unknown' : ''}`}>{countText(row)}</span>
              <div className="por-hacer-text">
                <strong>{row.title}</strong>
                <small>{row.hint}</small>
                {row.details.map(line => <small key={line} className="por-hacer-detail">• {line}</small>)}
              </div>
              <Link className="workers-button workers-button--primary por-hacer-go" to={row.to} state={row.linkState}>
                Resolver
              </Link>
            </li>
          ))}
        </ul>
      )}
      {updatedAt ? (
        <p className="por-hacer-note">
          Actualizado a las {new Date(updatedAt).toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' })}.
        </p>
      ) : null}
    </>
  );
}

export default function PorHacer() {
  const { settings } = useSettings();
  const inbox = useTodoInbox(todayInTimeZone(settings.timezone));
  const { refresh } = inbox;
  useEffect(() => { void refresh(); }, [refresh]);
  return (
    <div className="por-hacer-page">
      <header className="por-hacer-header">
        <div>
          <h1>Por hacer</h1>
          <p>Todo lo que espera una decisión tuya, en un solo lugar. Cada fila te lleva a la pantalla donde se resuelve.</p>
        </div>
        <ActionButton
          className="workers-button"
          action={async () => { await refresh(); return 'Lista actualizada'; }}
          pendingLabel="Actualizando…"
          errorPrefix="No se pudo actualizar"
        >
          Actualizar
        </ActionButton>
      </header>
      <TodoInboxView
        counts={inbox.counts} truncated={inbox.truncated} details={inbox.details} failed={inbox.failed}
        loaded={inbox.loaded} updatedAt={inbox.updatedAt}
      />
    </div>
  );
}
