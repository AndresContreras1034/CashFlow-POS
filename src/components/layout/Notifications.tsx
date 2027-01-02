import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { listAuditEvents } from '../../services/audit.service';
import type { AuditEvent } from '../../types';
import { moduleLabel } from '../../utils/audit';
import './Notifications.css';

const SEEN_KEY = 'cashflow-notifications-seen';
const CLEARED_KEY = 'cashflow-notifications-cleared';
const EVERY_MS = 30_000;
/** Un aviso de hace más de esto ya no es novedad: queda en Auditoría. */
const STAYS_MS = 2 * 24 * 60 * 60 * 1000;

type Filter = 'all' | 'sales' | 'problems';
const FILTERS: { key: Filter; label: string }[] = [
  { key: 'all', label: 'Todo' }, { key: 'sales', label: 'Ventas' }, { key: 'problems', label: 'Problemas' },
];
/** Lo rutinario no se avisa (sigue en Auditoría); un fallo se avisa siempre. */
const ROUTINE = new Set(['login', 'logout', 'drive_sync_publish', 'drive_sync_cleanup', 'drive_sync_configure']);
const worthTelling = (event: AuditEvent) => event.outcome === 'failure' || !ROUTINE.has(event.action);
const SALE_ACTIONS = new Set(['create', 'import', 'cancel', 'refund']);
const isSale = (event: AuditEvent) => event.module === 'sales' && SALE_ACTIONS.has(event.action);

const matches: Record<Filter, (event: AuditEvent) => boolean> = {
  all: () => true,
  sales: isSale,
  problems: event => event.outcome === 'failure',
};

const time = (iso: string) => new Date(iso).toLocaleTimeString('es-CO', { hour: 'numeric', minute: '2-digit' });

function dayLabel(iso: string, now = new Date()): string {
  const date = new Date(iso);
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === now.toDateString()) return 'Hoy';
  if (date.toDateString() === yesterday.toDateString()) return 'Ayer';
  return date.toLocaleDateString('es-CO', { weekday: 'long', day: 'numeric', month: 'long' });
}

const Bell = () => (
  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M6 9a6 6 0 0 1 12 0c0 6 2.5 7 2.5 7h-17S6 15 6 9Z" />
    <path d="M10 19.5a2.2 2.2 0 0 0 4 0" />
  </svg>
);

/** Lo último que pasó (sale de la auditoría), con el número de novedades sin ver. */
export function Notifications() {
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<Filter>('all');
  const [seen, setSeen] = useState(() => Number(localStorage.getItem(SEEN_KEY)) || 0);
  const [cleared, setCleared] = useState(() => Number(localStorage.getItem(CLEARED_KEY)) || 0);
  // Lo que estaba sin ver al abrir se sigue resaltando mientras el panel está abierto.
  const [highlightAfter, setHighlightAfter] = useState(seen);
  const drawerRef = useRef<HTMLElement | null>(null);

  const load = useCallback(() => {
    // Sin permiso para la auditoría no hay panel.
    void listAuditEvents({ sort_dir: 'desc', page_size: 100 })
      .then(page => setEvents(page.data.filter(worthTelling)))
      .catch(() => setEvents([]));
  }, []);
  useEffect(() => {
    load();
    const timer = window.setInterval(load, EVERY_MS);
    return () => window.clearInterval(timer);
  }, [load]);
  useEffect(() => {
    if (!open) return;
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    // Clic/toque fuera del panel lo cierra (además del fondo oscuro, por si algo lo tapa).
    const closeOutside = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && drawerRef.current && !drawerRef.current.contains(target)) setOpen(false);
    };
    window.addEventListener('keydown', close);
    document.addEventListener('pointerdown', closeOutside);
    return () => {
      window.removeEventListener('keydown', close);
      document.removeEventListener('pointerdown', closeOutside);
    };
  }, [open]);

  if (events.length === 0) return null;
  const since = Math.max(cleared, Date.now() - STAYS_MS);
  const current = events.filter(event => Date.parse(event.created_at) > since);
  const unread = current.filter(event => event.id > seen).length;
  const clear = () => {
    const now = Date.now();
    localStorage.setItem(CLEARED_KEY, String(now));
    setCleared(now);
  };
  const show = () => {
    setHighlightAfter(seen);
    const newest = Math.max(...events.map(event => event.id));
    localStorage.setItem(SEEN_KEY, String(newest));
    setSeen(newest);
    setFilter('all');
    setOpen(true);
    load();
  };

  const days: { label: string; events: AuditEvent[] }[] = [];
  for (const event of current.filter(matches[filter])) {
    const label = dayLabel(event.created_at);
    const last = days[days.length - 1];
    if (last?.label === label) last.events.push(event);
    else days.push({ label, events: [event] });
  }

  return (
    <div className="notifications">
      <button type="button" className="notifications-button" aria-expanded={open} onClick={show}>
        <Bell />
        <span>Notificaciones</span>
        {unread > 0 && <b className="notifications-badge">{unread > 99 ? '99+' : unread}</b>}
      </button>
      {open && createPortal(
        <div className="notifications-layer">
          <button type="button" className="notifications-backdrop" aria-label="Cerrar notificaciones" onClick={() => setOpen(false)} />
          <aside ref={drawerRef} className="notifications-drawer" aria-label="Notificaciones">
            <header>
              <h2>Notificaciones</h2>
              <div>
                {current.length > 0 && <button type="button" className="notifications-close" onClick={clear}>Limpiar</button>}
                <button type="button" className="notifications-close" onClick={() => setOpen(false)}>Cerrar</button>
              </div>
            </header>
            <div className="notifications-filters">
              {FILTERS.map(item => (
                <button type="button" key={item.key} aria-pressed={filter === item.key} onClick={() => setFilter(item.key)}>
                  {item.label}
                </button>
              ))}
            </div>
            <div className="notifications-list">
              {days.length === 0 && <p>No hay avisos nuevos. El historial completo está en Auditoría.</p>}
              {days.map(day => (
                <section key={day.label}>
                  <h3>{day.label}</h3>
                  {day.events.map(event => (
                    <article
                      key={event.id}
                      className={`notification notification--${event.outcome === 'failure' ? 'problem' : isSale(event) ? 'sale' : 'info'}${event.id > highlightAfter ? ' is-new' : ''}`}
                    >
                      <div>
                        <strong>{moduleLabel(event.module)}</strong>
                        <time dateTime={event.created_at}>{time(event.created_at)}</time>
                      </div>
                      <p>{event.summary}</p>
                    </article>
                  ))}
                </section>
              ))}
            </div>
            <footer><Link to="/audit" onClick={() => setOpen(false)}>Ver todo en Auditoría</Link></footer>
          </aside>
        </div>,
        document.body,
      )}
    </div>
  );
}
