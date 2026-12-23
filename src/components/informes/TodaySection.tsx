import { Link } from 'react-router-dom';
import { EmptyState } from '../ui/EmptyState';
import { formatMoney } from '../../utils/format';
import type { RouteStore } from '../../utils/routeStores';
import { MyDayCard } from './MyDayCard';

export interface StoreVisitStatus { label: string; tone: 'done' | 'report' | 'pending' }

/** Mis tiendas de hoy: usa el estado que ya calcula el portal (venta, informe o pendiente). */
export function TodaySection({ stores, status, sold, workerId }: {
  stores: RouteStore[]; status: Map<string, StoreVisitStatus>; sold: { count: number; total: number };
  /** Con el vendedor se muestra «Mi día» arriba. */
  workerId?: string;
}) {
  if (stores.length === 0) {
    return (
      <EmptyState className="informes-empty" icon="🏪" title="Aún no tienes tiendas en tu ruta" hint="Crea la primera desde «Visitas»; luego verás aquí tu avance del día.">
        <Link className="informes-link" to="/worker-report?s=visita">Ir a Visitas</Link>
      </EmptyState>
    );
  }
  const attended = stores.filter(store => (status.get(store.id)?.tone ?? 'pending') !== 'pending').length;
  const pending = stores.filter(store => (status.get(store.id)?.tone ?? 'pending') === 'pending');
  const percent = Math.round((attended / stores.length) * 100);
  return (
    <div className="informes-stack informes-enter">
      {workerId && <MyDayCard workerId={workerId} />}
      <section className="informes-card informes-summary" aria-label="Avance de hoy">
        <span className="informes-label">Avance de hoy</span>
        <strong className="informes-total informes-num">{attended} de {stores.length}</strong>
        <span className="informes-sub">tiendas atendidas</span>
        <div className="informes-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-label="Tiendas atendidas hoy">
          <i style={{ transform: `scaleX(${percent / 100})` }} />
        </div>
        <p className="informes-compare informes-num">Vendido hoy: {formatMoney(sold.total)} · {sold.count} {sold.count === 1 ? 'venta' : 'ventas'}</p>
      </section>
      <section className="informes-card" aria-label="Tiendas pendientes de hoy">
        <h2>{pending.length === 0 ? 'Atendiste todas tus tiendas' : `Faltan ${pending.length}`}</h2>
        {pending.length > 0 && (
          <ul className="informes-list informes-list--plain">
            {pending.slice(0, 8).map(store => (
              <li key={store.id}><span className="informes-row__main"><strong>{store.name}</strong><small>{store.address}, {store.municipality}</small></span></li>
            ))}
          </ul>
        )}
        {pending.length > 8 && <p className="informes-hint">y {pending.length - 8} más en «Mis tiendas».</p>}
        <Link className="informes-link" to="/worker-stores">Ver mis tiendas y ubicaciones</Link>
      </section>
    </div>
  );
}
