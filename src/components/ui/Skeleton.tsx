/** Esqueleto ligero de lista mientras carga (sin blur; solo un degradado que se desplaza). */
export function Skeleton({ rows = 4, label = 'Cargando' }: { rows?: number; label?: string }) {
  return (
    <div className="ui-skeleton" role="status" aria-label={label}>
      {Array.from({ length: rows }, (_, index) => <span key={index} className="ui-skeleton__row" />)}
    </div>
  );
}

export default Skeleton;
