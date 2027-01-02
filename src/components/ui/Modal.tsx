import React, { useEffect, useId, useRef } from 'react';
import './Modal.css';

interface ModalProps {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  width?: number;
}

/** Modales abiertos, del más antiguo al más reciente: Escape cierra solo el último. */
const openModals: symbol[] = [];

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export const Modal: React.FC<ModalProps> = ({ title, onClose, children, width = 560 }) => {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  // Siempre la versión más reciente de onClose, sin volver a suscribir el teclado en cada render.
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  // Con algo escrito, un clic fuera o Escape no cierran: se perdía todo. Quedan la × y «Cancelar».
  const dirtyRef = useRef(false);
  // Buscar no es escribir algo que se pueda perder.
  const markDirty = (event: React.SyntheticEvent) => {
    const field = event.target as HTMLInputElement;
    const label = `${field.getAttribute?.('placeholder') ?? ''} ${field.getAttribute?.('aria-label') ?? ''}`;
    if (field.type !== 'search' && !/busca/i.test(label)) dirtyRef.current = true;
  };

  useEffect(() => {
    const id = Symbol('modal');
    openModals.push(id);
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const panel = panelRef.current;

    // Foco dentro del modal: el primer campo si lo hay, si no el propio panel.
    const first = panel?.querySelector<HTMLElement>(
      'input:not([disabled]), textarea:not([disabled]), select:not([disabled])',
    );
    (first ?? panel)?.focus();

    const handleKey = (event: KeyboardEvent) => {
      if (openModals[openModals.length - 1] !== id) return;
      if (event.key === 'Escape') {
        if (!dirtyRef.current) closeRef.current();
        return;
      }
      if (event.key !== 'Tab' || !panel) return;
      // El Tab no sale del modal.
      const items = [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)];
      if (items.length === 0) {
        event.preventDefault();
        panel.focus();
        return;
      }
      const head = items[0];
      const tail = items[items.length - 1];
      if (event.shiftKey && (document.activeElement === head || document.activeElement === panel)) {
        event.preventDefault();
        tail.focus();
      } else if (!event.shiftKey && document.activeElement === tail) {
        event.preventDefault();
        head.focus();
      }
    };
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('keydown', handleKey);
      const index = openModals.indexOf(id);
      if (index >= 0) openModals.splice(index, 1);
      // Al cerrar, el foco vuelve a lo que lo abrió.
      previouslyFocused?.focus?.();
    };
  }, []);

  return (
    <div className="modal-overlay" onClick={e => e.target === e.currentTarget && !dirtyRef.current && onClose()}>
      <div
        ref={panelRef}
        className="modal-panel"
        style={{ maxWidth: width }}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <div className="modal-header">
          <h2 className="modal-title" id={titleId}>{title}</h2>
          <button type="button" className="modal-close" onClick={onClose} aria-label="Cerrar">×</button>
        </div>
        <div className="modal-body" onInput={markDirty} onChange={markDirty}
          onClick={event => {
            // Elegir con botones (marcado / sin marcar) también es algo que se perdería.
            if ((event.target as HTMLElement).closest?.('[aria-pressed]')) dirtyRef.current = true;
          }}>{children}</div>
      </div>
    </div>
  );
};
