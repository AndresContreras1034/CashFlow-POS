import { useElapsedSeconds } from '../../hooks/useReportQuery';

/** Estado de carga de una tarjeta: reserva altura (sin saltos) y, pasados 2 s, dice cuánto lleva. */
export function ReportLoading({ className = '', label = 'Cargando…' }: { className?: string; label?: string }) {
  const seconds = useElapsedSeconds();
  return (
    <div className={`reports-loading reports-card-loading ${className}`.trim()} role="status">
      <span className="reports-spinner" aria-hidden="true" />
      {seconds >= 2 ? `Calculando… ${seconds} s` : label}
    </div>
  );
}
