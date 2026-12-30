import { useEffect, useRef, useState } from 'react';
import {
  lastSeenAt, listNotifications, markSeen, NOTIFICATIONS_CHANGED, removeNotifications, testNotification, type PhoneNotification,
} from '../../utils/notifications';
import { ActionButton } from '../ui/ActionButton';
import './PhoneNotifications.css';

/** Un clic/toque cuenta como «fuera» si no cae dentro de ninguna de las zonas (panel, campana). */
export const isOutside = (target: Node | null, zones: ({ contains(node: Node): boolean } | null)[]): boolean =>
  target !== null && !zones.some(zone => zone?.contains(target));

const when = (at: number) => new Date(at).toLocaleString('es-CO', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

export function PhoneNotifications() {
  const [items, setItems] = useState<PhoneNotification[]>(() => listNotifications());
  const [seen, setSeen] = useState(lastSeenAt);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const load = () => setItems(listNotifications());
    window.addEventListener(NOTIFICATIONS_CHANGED, load);
    return () => window.removeEventListener(NOTIFICATIONS_CHANGED, load);
  }, []);

  const bellRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  // El número solo salta por lo que pide revisar; las ventas y avisos normales no lo suben.
  const unread = items.filter(item => item.tone === 'warn' && item.at > seen).length;
  const close = () => {
    const newest = items[0]?.at ?? seen;
    markSeen(newest);
    setSeen(newest);
    setOpen(false);
  };
  const closeRef = useRef(close);
  closeRef.current = close;

  // Clic o toque fuera del panel (y fuera de la campana, que ya alterna) o tecla Escape lo cierran.
  useEffect(() => {
    if (!open) return undefined;
    const onPointer = (event: Event) => {
      if (isOutside(event.target as Node | null, [panelRef.current, bellRef.current])) closeRef.current();
    };
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') closeRef.current(); };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <>
      <button
        ref={bellRef}
        type="button"
        className="phone-bell"
        aria-label={unread > 0 ? `Notificaciones, ${unread} sin ver` : 'Notificaciones'}
        onClick={() => (open ? close() : setOpen(true))}
      >
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6 9a6 6 0 0 1 12 0c0 6 2.5 7 2.5 7h-17S6 15 6 9Z" />
          <path d="M10 19.5a2.2 2.2 0 0 0 4 0" />
        </svg>
        {unread > 0 && <b>{unread > 9 ? '9+' : unread}</b>}
      </button>
      {open && (
        <section ref={panelRef} className="phone-notifications" aria-label="Notificaciones">
          <header>
            <strong>Notificaciones</strong>
            {items.length > 0 && <button type="button" onClick={() => removeNotifications()}>Borrar todas</button>}
            <button type="button" onClick={close}>Cerrar</button>
          </header>
          <ActionButton
            label="Probar aviso del celular"
            pendingLabel="Enviando aviso…"
            onAction={async () => {
              const message = await testNotification();
              return { message, failed: !message.startsWith('Enviado') };
            }}
          />
          {items.length === 0 ? <p>Aquí verás tus ventas y los avisos de sincronización.</p> : (
            <ul>
              {items.map((item, index) => (
                <li key={`${item.at}-${index}`} className={`is-${item.tone}${item.at > seen ? ' is-new' : ''}`}>
                  <span>{item.text}</span>
                  <small>{when(item.at)}</small>
                  <button type="button" className="phone-notifications__delete" aria-label={`Borrar aviso: ${item.text}`} onClick={() => removeNotifications(index)}>×</button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </>
  );
}
