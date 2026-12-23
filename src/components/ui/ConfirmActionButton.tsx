import type { ButtonHTMLAttributes } from 'react';
import { useAction, type UseActionOptions } from '../../hooks/useAction';
import type { ActionResult } from '../../utils/actionRunner';
import { ActionButtonView } from './ActionButton';

/**
 * Como `ActionButton`, pero primero pide confirmación (`confirm` devuelve false = el usuario cambió de opinión
 * y no se ejecuta nada ni se muestra «Listo»). Reutiliza `useAction`; no añade lógica de negocio.
 */
export function ConfirmActionButton({ confirm, onAction, label, pendingLabel, className, disabled, feedbackOptions, inlineMessage, ...rest }: {
  confirm: () => Promise<boolean> | boolean;
  onAction: () => Promise<ActionResult> | ActionResult;
  label: string;
  pendingLabel?: string;
  className?: string;
  disabled?: boolean;
  feedbackOptions?: UseActionOptions;
  inlineMessage?: boolean;
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onClick' | 'children' | 'className' | 'disabled'>) {
  const { state, message, run } = useAction(onAction, feedbackOptions);
  const start = async () => { if (await confirm()) void run(); };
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
      onClick={() => void start()}
      onRetry={() => void run()}
    />
  );
}

export default ConfirmActionButton;
