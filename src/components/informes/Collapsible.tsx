import { useState, type ReactNode } from 'react';

const KEY = 'informes-plegables:v1';
const memory = new Map<string, boolean>();

const read = (): Record<string, boolean> => {
  try { return JSON.parse(globalThis.sessionStorage?.getItem(KEY) ?? '{}') as Record<string, boolean>; } catch { return {}; }
};

/** Estado abierto/cerrado de una sección; dura lo que dure la sesión (no se guarda en disco). */
export const isOpenStored = (id: string): boolean => memory.get(id) ?? read()[id] ?? false;
export function rememberOpen(id: string, open: boolean) {
  memory.set(id, open);
  try { globalThis.sessionStorage?.setItem(KEY, JSON.stringify({ ...read(), [id]: open })); } catch { /* sin sessionStorage: queda en memoria */ }
}
export const resetOpenStateForTests = () => { memory.clear(); try { globalThis.sessionStorage?.removeItem(KEY); } catch { /* nada */ } };

/** Sección plegable: encabezado tocable con su cifra, y el detalle debajo solo si está abierta. */
export function Collapsible({ id, title, summary, children }: { id: string; title: string; summary?: string; children: ReactNode }) {
  const [open, setOpen] = useState(() => isOpenStored(id));
  const toggle = () => { rememberOpen(id, !open); setOpen(!open); };
  return (
    <section className={`informes-fold${open ? ' is-open' : ''}`}>
      <button type="button" className="informes-fold__head" aria-expanded={open} aria-controls={`fold-${id}`} onClick={toggle}>
        <span className="informes-fold__title">{title}</span>
        {summary && <span className="informes-fold__summary informes-num">{summary}</span>}
        <span className="informes-fold__chev" aria-hidden="true">›</span>
      </button>
      {open && <div id={`fold-${id}`} className="informes-fold__body">{children}</div>}
    </section>
  );
}
