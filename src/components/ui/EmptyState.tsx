import type { ReactNode } from 'react';

/** Estado vacío amable: qué pasa y qué hacer. */
export function EmptyState({ icon, title, hint, children }: { icon?: string; title: string; hint?: string; children?: ReactNode }) {
  return (
    <div className="ui-empty">
      {icon && <span className="ui-empty__icon" aria-hidden="true">{icon}</span>}
      <strong className="ui-empty__title">{title}</strong>
      {hint && <span className="ui-empty__hint">{hint}</span>}
      {children}
    </div>
  );
}

export default EmptyState;
