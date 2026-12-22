import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { useSlidingIndicator } from '../../hooks/useSlidingIndicator';
import { loadQueue, loadSyncState, SYNC_STATE_CHANGED } from '../../utils/driveSync';
import { FOCUSABLE, SIDE_MENU_ITEMS, isCloseSwipe, syncSummary, trapTabTarget } from './sideMenu';

export const SIDE_MENU_ID = 'mobile-side-menu';

interface Props {
  open: boolean;
  onClose: () => void;
  triggerRef: RefObject<HTMLElement | null>;
  workerName: string;
}

/** Menú lateral «push» con entrada «curtain drop». El panel empuja el contenido (lo hace el CSS del layout). */
export function MobileSideMenu({ open, onClose, triggerRef, workerName }: Props) {
  const { pathname } = useLocation();
  const panelRef = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(false);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const pill = useSlidingIndicator<HTMLUListElement>(`${pathname}|${open}`);
  const [sync, setSync] = useState(() => syncSummary(loadSyncState(), loadQueue().length));

  useEffect(() => {
    const refresh = () => setSync(syncSummary(loadSyncState(), loadQueue().length));
    refresh();
    globalThis.addEventListener(SYNC_STATE_CHANGED, refresh);
    return () => globalThis.removeEventListener(SYNC_STATE_CHANGED, refresh);
  }, [open]);

  // Foco: al abrir, al primer destino; al cerrar, de vuelta al botón que lo abrió.
  useEffect(() => {
    if (open) {
      panelRef.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus();
    } else if (wasOpen.current) {
      triggerRef.current?.focus();
    }
    wasOpen.current = open;
  }, [open, triggerRef]);

  // Escape cierra; Tab no se sale del panel.
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== 'Tab') return;
      const nodes = Array.from(panelRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []);
      const target = trapTabTarget(nodes.indexOf(document.activeElement as HTMLElement), nodes.length, event.shiftKey);
      if (target !== null) {
        event.preventDefault();
        nodes[target]?.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  return (
    <>
      <aside
        id={SIDE_MENU_ID}
        ref={panelRef}
        className="side-menu"
        aria-label="Menú de navegación"
        aria-hidden={!open}
        inert={!open}
        onTouchStart={event => { touch.current = { x: event.touches[0].clientX, y: event.touches[0].clientY }; }}
        onTouchEnd={event => {
          const start = touch.current;
          touch.current = null;
          const end = event.changedTouches[0];
          if (start && end && isCloseSwipe(end.clientX - start.x, end.clientY - start.y)) onClose();
        }}
      >
        <div className="side-menu__curtain">
          <div className="side-menu__who">
            <span className="side-menu__eyebrow">Vendedor</span>
            <strong>{workerName || 'Mi cuenta'}</strong>
            <span className={`side-menu__sync is-${sync.tone}`} role="status"><i aria-hidden="true" />{sync.text}</span>
          </div>
          <nav aria-label="Destinos">
            <ul className="side-menu__list" ref={pill.ref}>
              <li className="side-menu__ind" aria-hidden="true"><span className={pill.className} style={pill.style} /></li>
              {SIDE_MENU_ITEMS.map((item, index) => (
                <li key={item.to} style={{ ['--i' as string]: index }}>
                  <NavLink
                    to={item.to}
                    className={({ isActive }) => `side-menu__link${isActive ? ' is-active' : ''}`}
                    onClick={onClose}
                  >
                    {item.label}
                  </NavLink>
                </li>
              ))}
            </ul>
          </nav>
        </div>
      </aside>
    </>
  );
}
