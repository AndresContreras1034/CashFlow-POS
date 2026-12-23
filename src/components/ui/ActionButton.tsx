import type { ButtonHTMLAttributes } from 'react';
import { useAction, type UseActionOptions } from '../../hooks/useAction';
import type { ActionResult, ActionState } from '../../utils/actionRunner';
import './ActionButton.css';

/** Parte visible, sin estado propio: botón + región `aria-live` con el resultado. */
export function ActionButtonView({ state, message, label, pendingLabel = 'Un momento…', onClick, onRetry, className = '', disabled, inlineMessage = true, ...rest }: {
  state: ActionState;
  message: string | null;
  label: string;
  pendingLabel?: string;
  onClick: () => void;
  onRetry?: () => void;
  className?: string;
  disabled?: boolean;
  /** false: sin región de mensaje propia (botón dentro de una rejilla); el padre muestra el resultado. */
  inlineMessage?: boolean;
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onClick' | 'children' | 'className' | 'disabled'>) {
  const pending = state === 'pending';
  return (
    <>
      <button
        {...rest}
        type="button"
        className={`${className} action-btn action-btn--${state}`.trim()}
        disabled={disabled || pending}
        aria-busy={pending}
        onClick={onClick}
      >
        {pending && <span className="action-btn__spinner" aria-hidden="true" />}
        {state === 'success' && <span className="action-btn__mark" aria-hidden="true">✓</span>}
        <span>{pending ? pendingLabel : label}</span>
      </button>
      {inlineMessage && <div className="action-feedback" aria-live="polite" aria-atomic="true">
        {state === 'success' && message && (
          <p className="action-feedback__msg action-feedback__msg--ok"><span aria-hidden="true">✓ </span>{message}</p>
        )}
        {state === 'error' && message && (
          <p className="action-feedback__msg action-feedback__msg--error" role="alert">
            <span>{message}</span>
            {onRetry && <button type="button" className="action-feedback__retry" onClick={onRetry}>Reintentar</button>}
          </p>
        )}
      </div>}
    </>
  );
}

/** Botón de acción asíncrona con carga, resultado, sonido y reintento. Reemplaza `onClick={() => void …}`. */
export function ActionButton({ onAction, label, pendingLabel, className, disabled, feedbackOptions, inlineMessage, ...rest }: {
  onAction: () => Promise<ActionResult> | ActionResult;
  label: string;
  pendingLabel?: string;
  className?: string;
  disabled?: boolean;
  feedbackOptions?: UseActionOptions;
  inlineMessage?: boolean;
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onClick' | 'children' | 'className' | 'disabled'>) {
  const { state, message, run } = useAction(onAction, feedbackOptions);
  return (
    <ActionButtonView
      {...rest}
      state={state}
      message={message}
      label={label}
      pendingLabel={pendingLabel}
      className={className}
      disabled={disabled}
      inlineMessage={inlineMessage}
      onClick={() => void run()}
      onRetry={() => void run()}
    />
  );
}

export default ActionButton;
