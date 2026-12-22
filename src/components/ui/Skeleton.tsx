interface SkeletonProps {
  /** Texto accesible para lectores de pantalla. */
  label?: string;
  /** Número de filas/bloques. */
  rows?: number;
  variant?: 'rows' | 'blocks';
}

/** Esqueleto de carga: ocupa el espacio del contenido y avisa con role="status". */
export function Skeleton({ label = 'Cargando…', rows = 5, variant = 'rows' }: SkeletonProps) {
  return (
    <div
      className={`ui-skeleton-group${variant === 'rows' ? ' ui-skeleton-group--rows' : ''}`}
      role="status"
      aria-live="polite"
      aria-label={label}
    >
      {Array.from({ length: rows }, (_, index) => (
        <span
          key={index}
          className={`ui-skeleton ${variant === 'blocks' ? 'ui-skeleton--block' : 'ui-skeleton--line'}`}
          aria-hidden="true"
        />
      ))}
    </div>
  );
}

export default Skeleton;
