import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { useAction, type ActionResult, type ActionRunnerOptions } from '../../hooks/useAction';
import './ActionButton.css';

/** Mensaje de resultado en región aria-live (✓ en éxito, ✕ en error). */
export function ActionStatus({ state, message, banner = false, pendingText }: { state: string; message: string | null; banner?: boolean; pendingText?: string }) {
  const showPending = state === 'pending' && !!pendingText;
  return (
    <span
      className={`action-msg${banner ? ' action-msg--banner' : ''}${state === 'success' ? ' action-msg--success' : ''}${state === 'error' ? ' action-msg--error' : ''}`}
      role="status"
      aria-live="polite"
      aria-atomic="true"
    >
      {showPending ? (
        <>
          <ActionSpinner /> {pendingText}
        </>
      ) : message && (state === 'success' || state === 'error') ? (
        <>
          <span aria-hidden="true">{state === 'success' ? '✓ ' : '✕ '}</span>
          {message}
        </>
      ) : null}
    </span>
  );
}

export function ActionSpinner() {
  return <span className="action-spinner" aria-hidden="true" />;
}

export interface ActionButtonProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onClick' | 'children'>,
    ActionRunnerOptions {
  /** Lo que hace el botón. Devuelve el texto del resultado («3 jornadas recibidas»). */
  action: () => Promise<ActionResult> | ActionResult;
  /** Texto mientras trabaja: «Sincronizando…». */
  pendingLabel?: string;
  children: ReactNode;
  /** Se llama al terminar bien (por ejemplo, para refrescar datos). */
  onSuccess?: () => void;
  /** Confirmación previa (p. ej. askConfirm): si devuelve false no se ejecuta nada. */
  beforeRun?: () => Promise<boolean> | boolean;
}

/**
 * Botón con feedback: deshabilitado y con animación mientras trabaja (sin doble clic),
 * y al terminar muestra el RESULTADO concreto. Úsalo en toda acción asíncrona.
 */
export function ActionButton({
  action, pendingLabel, children, onSuccess, beforeRun, className, disabled, type = 'button',
  minPendingMs, successHideMs, successMessage, errorPrefix, silent, ...rest
}: ActionButtonProps) {
  const { state, message, pending, run } = useAction({ minPendingMs, successHideMs, successMessage, errorPrefix, silent });
  return (
    <span className="action-wrap">
      <button
        {...rest}
        type={type}
        className={`${className ?? ''} action-btn${pending ? ' action-btn--pending' : ''}`.trim()}
        disabled={disabled || pending}
        aria-busy={pending}
        onClick={() => {
          void (async () => {
            if (beforeRun && !(await beforeRun())) return;
            const ok = await run(action);
            if (ok) onSuccess?.();
          })();
        }}
      >
        {pending && <ActionSpinner />}
        <span>{pending ? pendingLabel ?? children : children}</span>
      </button>
      <ActionStatus state={state} message={message} />
    </span>
  );
}

export default ActionButton;
