import type { ReactNode } from 'react';

interface EmptyStateProps {
  title: string;
  text?: string;
  icon?: string;
  /** Acción sugerida (por ejemplo, un botón existente). */
  action?: ReactNode;
}

/** Estado vacío útil: explica por qué no hay datos y qué hacer. */
export function EmptyState({ title, text, icon = '📭', action }: EmptyStateProps) {
  return (
    <div className="ui-empty" role="status">
      <span className="ui-empty__icon" aria-hidden="true">{icon}</span>
      <strong className="ui-empty__title">{title}</strong>
      {text && <p className="ui-empty__text">{text}</p>}
      {action && <div className="ui-empty__action">{action}</div>}
    </div>
  );
}

export default EmptyState;
