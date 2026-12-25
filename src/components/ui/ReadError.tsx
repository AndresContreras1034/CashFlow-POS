import type { ReadState } from '../../utils/readState';
import { READ_ERROR_TEXT } from '../../utils/readState';

/** «No se pudo leer · Reintentar» discreto; no se dibuja si la lectura va bien. */
export function ReadError<T>({ state, label, onRetry }: { state: ReadState<T>; label?: string; onRetry: () => void }) {
  if (state.status !== 'error') return null;
  return (
    <span className="read-error" role="status">
      {READ_ERROR_TEXT}{label ? ` ${label}` : ''} ·{' '}
      <button type="button" className="read-error__retry" onClick={onRetry}>Reintentar</button>
    </span>
  );
}
