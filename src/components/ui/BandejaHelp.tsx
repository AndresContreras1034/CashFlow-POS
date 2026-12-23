import { useEffect, useState } from 'react';
import { isTypingTarget } from '../../utils/bandejaShortcuts';

/**
 * Ayuda de los atajos de una bandeja (ADM-18): siempre muestra la línea corta y un botón «?»
 * (o la tecla «?», fuera de un campo de texto) despliega la explicación completa.
 */
export function BandejaHelp({ text, applyLabel, rejectLabel }: { text: string; applyLabel: string; rejectLabel: string }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== '?' || event.ctrlKey || event.altKey || event.metaKey || event.defaultPrevented || isTypingTarget(event.target)) return;
      setOpen(value => !value);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  return (
    <div className="sale-edits__shortcuts-wrap">
      <p className="sale-edits__shortcuts">
        {text}{' '}
        <button type="button" className="workers-link-button" aria-expanded={open} aria-label="Ayuda de atajos de teclado" onClick={() => setOpen(value => !value)}>?</button>
      </p>
      {open && (
        <ul className="sale-edits__shortcuts-help" role="note">
          <li><kbd>J</kbd> / <kbd>K</kbd>: pasar a la tarjeta siguiente o anterior (queda resaltada).</li>
          <li><kbd>A</kbd>: {applyLabel} la tarjeta resaltada; pulsa el mismo botón, así que da el mismo aviso y pide lo mismo que él.</li>
          <li><kbd>R</kbd>: {rejectLabel} la tarjeta resaltada; si pide un motivo, lleva el cursor al campo del motivo.</li>
          <li>No funcionan mientras escribes en un campo ni con una ventana abierta. <kbd>?</kbd> muestra u oculta esta ayuda.</li>
        </ul>
      )}
    </div>
  );
}
