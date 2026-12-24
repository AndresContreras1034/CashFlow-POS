import type { RouteScope } from '../../utils/routeScope';

interface Props {
  scope: RouteScope;
  todayCount: number;
  allCount: number;
  noToday: boolean;
  onChange: (scope: RouteScope) => void;
}

/** Conmutador «Hoy (N) / Todas (M)». Sin tiendas hoy solo muestra el aviso (se ven todas). */
export function RouteScopeToggle({ scope, todayCount, allCount, noToday, onChange }: Props) {
  if (noToday) {
    return <p className="route-scope-notice" role="status">No tienes tiendas asignadas para hoy</p>;
  }
  return (
    <>
      <div className="route-scope" role="group" aria-label="Qué tiendas mostrar">
        <button type="button" aria-pressed={scope === 'today'} onClick={() => onChange('today')}>
          Hoy ({todayCount})
        </button>
        <button type="button" aria-pressed={scope === 'all'} onClick={() => onChange('all')}>
          Todas ({allCount})
        </button>
      </div>
      <p className="route-scope-status" aria-live="polite">
        {scope === 'today' ? `Ruta de hoy: ${todayCount} ${todayCount === 1 ? 'tienda' : 'tiendas'}` : `Todas tus tiendas: ${allCount}`}
      </p>
    </>
  );
}
