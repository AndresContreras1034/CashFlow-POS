import type { ReactNode } from 'react';

/** Estado vacío amable: qué pasa y qué hacer. */
export function EmptyState({ icon, title, hint, className = '', role, children }: {
  icon?: string; title?: string; hint?: ReactNode; className?: string; role?: 'status'; children?: ReactNode;
}) {
  return (
    <div className={`ui-empty ${className}`.trim()} role={role}>
      {icon && <span className="ui-empty__icon" aria-hidden="true">{icon}</span>}
      {title && <strong className="ui-empty__title">{title}</strong>}
      {hint && <span className="ui-empty__hint">{hint}</span>}
      {children}
    </div>
  );
}

export default EmptyState;
