import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { listAuditEvents } from '../../services/audit.service';
import type { AuditEvent } from '../../types';
import { moduleLabel } from '../../utils/audit';
import './Notifications.css';

const SEEN_KEY = 'cashflow-notifications-seen';
const EVERY_MS = 30_000;

const when = (iso: string) => new Date(iso).toLocaleString('es-CO', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

/** Lo último que pasó (sale de la auditoría), con el número de novedades sin ver. */
export function Notifications() {
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState(() => Number(localStorage.getItem(SEEN_KEY)) || 0);
  // Lo que estaba sin ver al abrir se sigue resaltando mientras el panel está abierto.
  const [highlightAfter, setHighlightAfter] = useState(seen);

  const load = useCallback(() => {
    // Sin permiso para la auditoría no hay panel.
    void listAuditEvents({ sort_dir: 'desc', page_size: 30 })
      .then(page => setEvents(page.data))
      .catch(() => setEvents([]));
  }, []);
  useEffect(() => {
    load();
    const timer = window.setInterval(load, EVERY_MS);
    return () => window.clearInterval(timer);
  }, [load]);

  if (events.length === 0) return null;
  const unread = events.filter(event => event.id > seen).length;
  const toggle = () => {
    if (!open) {
      setHighlightAfter(seen);
      const newest = Math.max(...events.map(event => event.id));
      localStorage.setItem(SEEN_KEY, String(newest));
      setSeen(newest);
      load();
    }
    setOpen(!open);
  };

  return (
    <div className="notifications">
      <button type="button" className="notifications-button" aria-expanded={open} onClick={toggle}>
        <span aria-hidden="true">🔔</span> Notificaciones
        {unread > 0 && <span className="notifications-badge">{unread >= 30 ? '30+' : unread}</span>}
      </button>
      {open && (
        <>
          <button type="button" className="notifications-backdrop" aria-label="Cerrar notificaciones" onClick={() => setOpen(false)} />
          <section className="notifications-panel" aria-label="Notificaciones">
            <header>
              <strong>Notificaciones</strong>
              <Link to="/audit" onClick={() => setOpen(false)}>Ver auditoría</Link>
            </header>
            <ul>
              {events.map(event => (
                <li
                  key={event.id}
                  className={`${event.outcome === 'failure' ? 'is-failure' : ''}${event.id > highlightAfter ? ' is-new' : ''}`}
                >
                  <span>{event.summary}</span>
                  <small>{moduleLabel(event.module)} · {when(event.created_at)}</small>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </div>
  );
}
