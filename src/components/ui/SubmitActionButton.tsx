import type { FormEvent } from 'react';
import { useAction, type UseActionOptions } from '../../hooks/useAction';
import type { ActionResult } from '../../utils/actionRunner';
import { ActionButtonView } from './ActionButton';

/**
 * Para formularios: el envío (clic, toque o Enter) ejecuta `action` UNA sola vez mientras corre
 * (un segundo toque no hace nada), el botón muestra «pendingLabel» y el resultado/error sale JUNTO al botón.
 * La validación nativa del formulario (required, min…) se respeta porque el botón es un submit real.
 * Uso: `const f = useSubmitAction(guardar); <form onSubmit={f.onSubmit}> … <SubmitActionButton f={f} label="Guardar" />`.
 */
export function useSubmitAction(action: () => Promise<ActionResult> | ActionResult, options?: UseActionOptions) {
  const act = useAction(action, options);
  return {
    ...act,
    onSubmit: (e: FormEvent) => { e.preventDefault(); void act.run(); },
  };
}

export function SubmitActionButton({ form, label, pendingLabel, className, disabled }: {
  form: ReturnType<typeof useSubmitAction>;
  label: string;
  pendingLabel?: string;
  className?: string;
  disabled?: boolean;
}) {
  return (
    <ActionButtonView
      type="submit"
      state={form.state}
      message={form.message}
      label={label}
      pendingLabel={pendingLabel}
      className={className}
      disabled={disabled}
      onClick={() => undefined}
      onRetry={() => void form.run()}
    />
  );
}
