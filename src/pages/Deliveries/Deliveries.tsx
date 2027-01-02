import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { EmptyState } from '../../components/ui/EmptyState';
import { Skeleton } from '../../components/ui/Skeleton';
import { ActionStatus } from '../../components/ui/ActionButton';
import { useAction } from '../../hooks/useAction';
import { listRouteStores } from '../../services/fieldTeam.service';
import {
  deleteDeliveryRoute, getWeeklyDeliveries, listOverdueDeliveries, markDeliveryDone, type OverdueDelivery, listDeliveryDrivers, listDeliveryRoutes,
  listSalesForDelivery, saveDeliveryDriver, saveDeliveryRoute, setDeliveryRouteDriver,
  setDeliveryRouteStops, setSaleDelivery, scheduleDeliveriesByRoute,
  addStoreToDeliveryRoute, listDeliveryDayRules, saveDeliveryDayRule, setDeliveryRouteWorker, type DeliveryDayRule,
  type DeliveryDriver, type DeliveryRoute, type SaleForDelivery, type WeekPlan,
} from '../../services/deliveries.service';
import type { RouteStore } from '../../utils/routes';
import {
  WEEKDAYS, addDays, dateInWeek, driverFormError, mondayOf, moveItem, weekdayLabel,
} from '../../utils/deliveries';
import { askConfirm } from '../../utils/confirm';
import { formatMoney } from '../../utils/format';
import { listDeliveryResults, type DeliveryResult } from '../../services/agenda.service';
import AgendaTab from './AgendaTab';
import { ResultBadge } from './ResultBadge';
import { LoadList } from './LoadList';
import { listFieldWorkers, type FieldWorker } from '../../services/fieldTeam.service';
import './Deliveries.css';
import './Agenda.css';

type Tab = 'week' | 'agenda' | 'routes' | 'drivers';

const errorText = (error: unknown): string =>
  typeof error === 'string' ? error : error instanceof Error ? error.message : 'No se pudo completar la acción.';

const todayLocal = (): string => {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
};

const daySummary = (statuses: (DeliveryResult['status'] | undefined)[]): string => {
  const done = statuses.filter(status => status === 'delivered').length;
  const failed = statuses.filter(status => status === 'not_delivered').length;
  return `✓ ${done} entregada(s) · ✕ ${failed} no entregada(s) · ${statuses.length - done - failed} pendiente(s)`;
};

const dayLabel = (date: string): string =>
  new Date(`${date}T12:00:00`).toLocaleDateString('es-CO', { day: 'numeric', month: 'short' });

export default function Deliveries() {
  const [tab, setTab] = useState<Tab>('week');
  return (
    <div className="deliveries-page">
      <header className="deliveries-header">
        <h1>Entregas</h1>
        <p>Rutas de entrega por día de la semana, entregadores y las ventas que se llevan cada día.</p>
      </header>
      <nav className="deliveries-tabs" aria-label="Secciones de entregas">
        {([['week', 'Entregas de la semana'], ['agenda', 'Agenda'], ['routes', 'Rutas por día'], ['drivers', 'Entregadores']] as const).map(
          ([id, label]) => (
            <button
              key={id}
              type="button"
              className={tab === id ? 'deliveries-tab deliveries-tab--active' : 'deliveries-tab'}
              aria-pressed={tab === id}
              onClick={() => setTab(id)}
            >
              {label}
            </button>
          ),
        )}
      </nav>
      {tab === 'week' && <WeekTab />}
      {tab === 'agenda' && <AgendaTab />}
      {tab === 'routes' && <RoutesTab />}
      {tab === 'drivers' && <DriversTab />}
    </div>
  );
}

/* ───────────────────────── Entregadores ───────────────────────── */

const EMPTY_DRIVER = { id: null as number | null, name: '', phone: '', vehicle: '', notes: '', is_active: true };

function DriversTab() {
  const [drivers, setDrivers] = useState<DeliveryDriver[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [form, setForm] = useState<typeof EMPTY_DRIVER | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const act = useAction();
  const busy = act.pending;

  const load = useCallback(async () => {
    try {
      setDrivers(await listDeliveryDrivers());
      setLoadError(null);
    } catch (error) {
      setLoadError(errorText(error));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!form) return;
    const invalid = driverFormError(form);
    if (invalid) { setFormError(invalid); return; }
    void act.run(async () => {
      await saveDeliveryDriver({
        id: form.id,
        name: form.name,
        phone: form.phone || null,
        vehicle: form.vehicle || null,
        notes: form.notes || null,
        is_active: form.is_active,
      });
      setForm(null);
      setFormError(null);
      await load();
      return form.id ? `Entregador «${form.name}» actualizado` : `Entregador «${form.name}» creado`;
    }, { errorPrefix: 'No se pudo guardar el entregador' });
  };

  const toggle = (driver: DeliveryDriver) =>
    act.run(async () => {
      await saveDeliveryDriver({ ...driver, phone: driver.phone, is_active: !driver.is_active });
      setLoadError(null);
      await load();
      return `${driver.name}: ${driver.is_active ? 'desactivado' : 'activado'}`;
    }, { errorPrefix: 'No se pudo cambiar el estado' });

  return (
    <section className="deliveries-section" aria-label="Entregadores">
      <div className="deliveries-toolbar">
        <span className="deliveries-hint">Quien lleva los pedidos. No es lo mismo que un vendedor de ruta (Trabajadores).</span>
        <button type="button" className="btn" onClick={() => { setForm({ ...EMPTY_DRIVER }); setFormError(null); }}>
          ＋ Nuevo entregador
        </button>
      </div>
      {loadError && <p className="form-error" role="alert">{loadError}</p>}
      <ActionStatus state={act.state} message={act.message} banner pendingText="Guardando…" />
      {form && (
        <form className="deliveries-form" onSubmit={event => void submit(event)}>
          <label>Nombre
            <input className="form-input" value={form.name} maxLength={120} autoFocus
              onChange={event => setForm({ ...form, name: event.target.value })} />
          </label>
          <label>Teléfono (opcional)
            <input className="form-input" value={form.phone} maxLength={40} inputMode="tel"
              onChange={event => setForm({ ...form, phone: event.target.value })} />
          </label>
          <label>Vehículo (opcional)
            <input className="form-input" value={form.vehicle} maxLength={80} placeholder="Moto, camioneta…"
              onChange={event => setForm({ ...form, vehicle: event.target.value })} />
          </label>
          <label className="deliveries-wide">Nota (opcional)
            <input className="form-input" value={form.notes} maxLength={1000}
              onChange={event => setForm({ ...form, notes: event.target.value })} />
          </label>
          <label className="deliveries-check">
            <input type="checkbox" checked={form.is_active}
              onChange={event => setForm({ ...form, is_active: event.target.checked })} /> Activo
          </label>
          {formError && <p className="form-error deliveries-wide" role="alert">{formError}</p>}
          <div className="deliveries-actions deliveries-wide">
            <button type="submit" className="btn" disabled={busy}>{form.id ? 'Guardar cambios' : 'Crear entregador'}</button>
            <button type="button" className="btn" onClick={() => setForm(null)}>Cancelar</button>
          </div>
        </form>
      )}
      {drivers === null && !loadError && <Skeleton label="Cargando entregadores…" rows={4} />}
      {drivers?.length === 0 && (
        <EmptyState title="Aún no hay entregadores" text="Crea el primero para poder asignarlo a una ruta." icon="🛵" />
      )}
      {drivers && drivers.length > 0 && (
        <table className="deliveries-table">
          <thead><tr><th>Nombre</th><th>Teléfono</th><th>Vehículo</th><th>Rutas</th><th>Estado</th><th /></tr></thead>
          <tbody>
            {drivers.map(driver => (
              <tr key={driver.id} className={driver.is_active ? '' : 'deliveries-row--off'}>
                <td>{driver.name}{driver.notes && <small className="deliveries-note">{driver.notes}</small>}</td>
                <td>{driver.phone ?? '—'}</td>
                <td>{driver.vehicle ?? '—'}</td>
                <td>{driver.routes}</td>
                <td>{driver.is_active ? 'Activo' : 'Inactivo'}</td>
                <td className="deliveries-actions">
                  <button type="button" className="btn" onClick={() => {
                    setForm({
                      id: driver.id, name: driver.name, phone: driver.phone ?? '', vehicle: driver.vehicle ?? '',
                      notes: driver.notes ?? '', is_active: driver.is_active,
                    });
                    setFormError(null);
                  }}>Editar</button>
                  <button type="button" className="btn" onClick={() => void toggle(driver)} disabled={busy}>
                    {driver.is_active ? 'Desactivar' : 'Activar'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

/* ───────────────────────── Rutas por día ───────────────────────── */

function RoutesTab() {
  const [routes, setRoutes] = useState<DeliveryRoute[] | null>(null);
  const [drivers, setDrivers] = useState<DeliveryDriver[]>([]);
  const [stores, setStores] = useState<RouteStore[]>([]);
  const [workers, setWorkers] = useState<FieldWorker[]>([]);
  const [rules, setRules] = useState<DeliveryDayRule[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [newRoute, setNewRoute] = useState<{ weekday: number; name: string; driverId: string } | null>(null);
  const [editing, setEditing] = useState<{ id: number; ids: number[]; filter: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const [r, d, s, w, days] = await Promise.all([
        listDeliveryRoutes(), listDeliveryDrivers(), listRouteStores(), listFieldWorkers(), listDeliveryDayRules(),
      ]);
      setRoutes(r); setDrivers(d); setStores(s);
      setWorkers(Array.isArray(w) ? w : []); setRules(Array.isArray(days) ? days : []);
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const act = useAction();
  const run = (action: () => Promise<unknown>, okText = 'Ruta guardada') =>
    act.run(async () => {
      const result = await action();
      setError(null);
      await load();
      if (result && typeof result === 'object' && 'silent' in result) return result as { message: string; silent: boolean };
      return okText;
    }, { errorPrefix: 'No se pudo guardar la ruta' });

  const activeDrivers = drivers.filter(driver => driver.is_active);
  const storeById = useMemo(() => new Map(stores.map(store => [Number(store.id), store])), [stores]);

  const createRoute = (event: FormEvent) => {
    event.preventDefault();
    if (!newRoute) return;
    void run(async () => {
      await saveDeliveryRoute({
        id: null, weekday: newRoute.weekday, name: newRoute.name,
        driver_id: newRoute.driverId ? Number(newRoute.driverId) : null, is_active: true,
      });
      setNewRoute(null);
    }, `Ruta «${newRoute.name}» creada`);
  };

  return (
    <section className="deliveries-section" aria-label="Rutas por día">
      <div className="deliveries-toolbar">
        <span className="deliveries-hint">Plantilla semanal fija: cada día puede tener varias rutas, con su entregador y tiendas en orden.</span>
        <button type="button" className="btn" onClick={() => setNewRoute({ weekday: 1, name: '', driverId: '' })}>＋ Nueva ruta</button>
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
      <ActionStatus state={act.state} message={act.message} banner pendingText="Guardando…" />
      <fieldset className="deliveries-rules">
        <legend>¿Cuándo se entrega lo que se vende?</legend>
        {WEEKDAYS.map(day => (
          <label key={day.value}>Lo del {day.label.toLowerCase()} se entrega
            <select className="form-input"
              value={rules.find(rule => rule.sale_weekday === day.value)?.delivery_weekday ?? ''}
              onChange={event => void run(() =>
                saveDeliveryDayRule(day.value, event.target.value ? Number(event.target.value) : null), 'Regla guardada')}>
              <option value="">El siguiente día de ruta</option>
              {WEEKDAYS.map(option => <option key={option.value} value={option.value}>El {option.label.toLowerCase()}</option>)}
            </select>
          </label>
        ))}
        <p className="deliveries-hint">
          Al importar las ventas quedan programadas solas, si la tienda está en una ruta de ese día.
        </p>
      </fieldset>
      {newRoute && (
        <form className="deliveries-form" onSubmit={createRoute}>
          <label>Día
            <select className="form-input" value={newRoute.weekday}
              onChange={event => setNewRoute({ ...newRoute, weekday: Number(event.target.value) })}>
              {WEEKDAYS.map(day => <option key={day.value} value={day.value}>{day.label}</option>)}
            </select>
          </label>
          <label>Nombre de la ruta
            <input className="form-input" value={newRoute.name} maxLength={120} autoFocus
              onChange={event => setNewRoute({ ...newRoute, name: event.target.value })} />
          </label>
          <label>Entregador
            <select className="form-input" value={newRoute.driverId}
              onChange={event => setNewRoute({ ...newRoute, driverId: event.target.value })}>
              <option value="">Sin asignar</option>
              {activeDrivers.map(driver => <option key={driver.id} value={driver.id}>{driver.name}</option>)}
            </select>
          </label>
          <div className="deliveries-actions deliveries-wide">
            <button type="submit" className="btn" disabled={!newRoute.name.trim()}>Crear ruta</button>
            <button type="button" className="btn" onClick={() => setNewRoute(null)}>Cancelar</button>
          </div>
        </form>
      )}
      {routes === null && !error && <Skeleton label="Cargando rutas…" rows={5} />}
      {routes?.length === 0 && (
        <EmptyState title="Aún no hay rutas" text="Crea una ruta para un día de la semana y asígnale entregador y tiendas." icon="🗺️" />
      )}
      {routes && routes.length > 0 && WEEKDAYS.map(day => {
        const ofDay = routes.filter(route => route.weekday === day.value);
        if (ofDay.length === 0) return null;
        return (
          <div key={day.value} className="deliveries-day">
            <h2>{day.label}</h2>
            {ofDay.map(route => (
              <article key={route.id} className={route.is_active ? 'deliveries-route' : 'deliveries-route deliveries-route--off'}>
                <div className="deliveries-route-head">
                  <strong>{route.name}{!route.is_active && ' (inactiva)'}</strong>
                  <label className="deliveries-inline">Quién entrega
                    <select className="form-input"
                      value={route.driver_worker_id ? `w:${route.driver_worker_id}` : route.driver_id ?? ''}
                      onChange={event => {
                        const value = event.target.value;
                        void run(() => (value.startsWith('w:')
                          ? setDeliveryRouteWorker(route.id, value.slice(2))
                          : setDeliveryRouteDriver(route.id, value ? Number(value) : null)));
                      }}>
                      <option value="">Sin asignar</option>
                      {workers.length > 0 && (
                        <optgroup label="Trabajadores (celular)">
                          {workers.filter(w => w.is_active || w.id === route.driver_worker_id).map(worker => (
                            <option key={worker.id} value={`w:${worker.id}`}>{worker.name}</option>
                          ))}
                        </optgroup>
                      )}
                      {drivers.filter(d => (d.is_active || d.id === route.driver_id)
                        && !(d.id === route.driver_id && route.driver_worker_id)).map(driver => (
                        <option key={driver.id} value={driver.id} disabled={!driver.is_active}>
                          {driver.name}{driver.is_active ? '' : ' (inactivo)'}
                        </option>
                      ))}
                    </select>
                  </label>
                  <span className="deliveries-actions">
                    <button type="button" className="btn" onClick={() => setEditing({ id: route.id, ids: route.stops.map(s => s.customer_id), filter: '' })}>
                      Tiendas ({route.stops.length})
                    </button>
                    <button type="button" className="btn" onClick={() => void run(() => saveDeliveryRoute({
                      id: route.id, weekday: route.weekday, name: route.name, driver_id: route.driver_id, is_active: !route.is_active,
                    }), `Ruta «${route.name}» ${route.is_active ? 'desactivada' : 'activada'}`)} disabled={act.pending}>{route.is_active ? 'Desactivar' : 'Activar'}</button>
                    <button type="button" className="btn btn-danger" onClick={() => void run(async () => {
                      if (!await askConfirm(`¿Borrar la ruta «${route.name}»? Si ya tiene ventas asignadas no se borra: desactívala.`)) {
                        return { message: 'Borrado cancelado', silent: true };
                      }
                      await deleteDeliveryRoute(route.id);
                    }, `Ruta «${route.name}» borrada`)} disabled={act.pending}>Borrar</button>
                  </span>
                </div>
                {route.is_active && !route.driver_id && !route.driver_worker_id && (
                  <p className="form-error">Sin «Quién entrega»: estas entregas no le llegan a ningún celular.</p>
                )}
                {editing?.id === route.id ? (
                  <StopsEditor
                    ids={editing.ids}
                    filter={editing.filter}
                    stores={stores}
                    storeById={storeById}
                    onFilter={filter => setEditing({ ...editing, filter })}
                    onChange={ids => setEditing({ ...editing, ids })}
                    onCancel={() => setEditing(null)}
                    onSave={() => void run(async () => { await setDeliveryRouteStops(route.id, editing.ids); setEditing(null); }, `Tiendas de «${route.name}» guardadas`)}
                  />
                ) : route.stops.length === 0 ? (
                  <p className="deliveries-hint">Sin tiendas todavía.</p>
                ) : (
                  <ol className="deliveries-stops">
                    {route.stops.map(stop => <li key={stop.customer_id}>{stop.name}{stop.address && <small> — {stop.address}</small>}</li>)}
                  </ol>
                )}
              </article>
            ))}
          </div>
        );
      })}
    </section>
  );
}

function StopsEditor({ ids, filter, stores, storeById, onFilter, onChange, onCancel, onSave }: {
  ids: number[]; filter: string; stores: RouteStore[]; storeById: Map<number, RouteStore>;
  onFilter: (value: string) => void; onChange: (ids: number[]) => void; onCancel: () => void; onSave: () => void;
}) {
  const query = filter.trim().toLowerCase();
  const candidates = stores.filter(store => !ids.includes(Number(store.id)) && (!query || store.name.toLowerCase().includes(query))).slice(0, 8);
  return (
    <div className="deliveries-editor">
      <ol className="deliveries-stops">
        {ids.map((id, index) => (
          <li key={id}>
            {storeById.get(id)?.name ?? `Cliente ${id} (inactivo)`}
            <span className="deliveries-actions">
              <button type="button" className="btn" aria-label="Subir" disabled={index === 0} onClick={() => onChange(moveItem(ids, index, -1))}>↑</button>
              <button type="button" className="btn" aria-label="Bajar" disabled={index === ids.length - 1} onClick={() => onChange(moveItem(ids, index, 1))}>↓</button>
              <button type="button" className="btn" aria-label="Quitar" onClick={() => onChange(ids.filter(other => other !== id))}>✕</button>
            </span>
          </li>
        ))}
      </ol>
      <input className="form-input" placeholder="Buscar tienda para agregar…" value={filter} onChange={event => onFilter(event.target.value)} />
      <ul className="deliveries-candidates">
        {candidates.map(store => (
          <li key={store.id}><button type="button" className="btn" onClick={() => onChange([...ids, Number(store.id)])}>＋ {store.name}</button></li>
        ))}
        {candidates.length === 0 && <li className="deliveries-hint">No hay más tiendas que coincidan.</li>}
      </ul>
      <div className="deliveries-actions">
        <button type="button" className="btn" onClick={onSave}>Guardar tiendas</button>
        <button type="button" className="btn" onClick={onCancel}>Cancelar</button>
      </div>
    </div>
  );
}

/* ───────────────────────── Entregas de la semana ───────────────────────── */

function WeekTab() {
  const [monday, setMonday] = useState(() => mondayOf(todayLocal()));
  const [plan, setPlan] = useState<WeekPlan | null>(null);
  const [routes, setRoutes] = useState<DeliveryRoute[]>([]);
  const [pendingSales, setPendingSales] = useState<SaleForDelivery[]>([]);
  const [overdue, setOverdue] = useState<OverdueDelivery[]>([]);
  const [results, setResults] = useState<Map<number, DeliveryResult>>(new Map());
  const [error, setError] = useState<string | null>(null);
  const [assign, setAssign] = useState<{ saleId: number; weekday: number; routeId: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const [p, r, s, res, late] = await Promise.all([
        getWeeklyDeliveries(monday), listDeliveryRoutes(), listSalesForDelivery(true), listDeliveryResults(monday),
        listOverdueDeliveries(),
      ]);
      setOverdue(late ?? []);
      setPlan(p); setRoutes(r); setPendingSales(s);
      setResults(new Map(res.map(item => [item.sale_id, item])));
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  }, [monday]);
  useEffect(() => { setPlan(null); void load(); }, [load]);

  const act = useAction({ errorPrefix: 'No se pudo programar la entrega' });
  const save = (saleId: number, date: string | null, routeId: number | null) =>
    act.run(async () => {
      await setSaleDelivery(saleId, date, routeId);
      setAssign(null);
      setError(null);
      await load();
      return date ? `Entrega de la venta #${saleId} programada` : `Entrega de la venta #${saleId} quitada`;
    });

  const scheduleAll = () =>
    act.run(async () => {
      const done = await scheduleDeliveriesByRoute();
      await load();
      return done > 0
        ? `${done} venta(s) programadas según la ruta de cada tienda`
        : 'No había ventas de la última semana para tiendas con ruta';
    });

  const addToRoute = (saleId: number, routeId: number) =>
    act.run(async () => {
      const done = await addStoreToDeliveryRoute(routeId, saleId);
      await load();
      return done > 0
        ? 'Tienda añadida a la ruta y venta programada'
        : 'Tienda añadida a la ruta. Esta venta no se programó: la regla de días no coincide con esa ruta';
    });

  const routesOf = (weekday: number) => routes.filter(route => route.weekday === weekday && route.is_active);

  return (
    <section className="deliveries-section" aria-label="Entregas de la semana">
      <div className="deliveries-toolbar">
        <div className="deliveries-actions">
          <button type="button" className="btn" onClick={() => setMonday(addDays(monday, -7))}>← Semana anterior</button>
          <strong>Semana del {dayLabel(monday)} al {dayLabel(addDays(monday, 6))}</strong>
          <button type="button" className="btn" onClick={() => setMonday(addDays(monday, 7))}>Semana siguiente →</button>
          <button type="button" className="btn" onClick={() => setMonday(mondayOf(todayLocal()))}>Esta semana</button>
        </div>
        {plan && (
          <span className="deliveries-hint">{plan.sales_count} entrega(s) · {formatMoney(plan.total)}</span>
        )}
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
      <ActionStatus state={act.state} message={act.message} banner pendingText="Guardando…" />
      {plan === null && !error && <Skeleton label="Cargando entregas…" rows={6} />}
      {plan && plan.sales_count === 0 && (
        <EmptyState title="Ninguna venta tiene entrega esta semana" text="Programa abajo las ventas recientes: elige el día y, si quieres, la ruta." icon="📦" />
      )}
      {plan && (
        <div className="deliveries-week">
          {plan.days.map(day => (
            <div key={day.date} className="deliveries-daycard">
              <h3>{weekdayLabel(day.weekday)} <small>{dayLabel(day.date)}</small></h3>
              <p className="deliveries-hint">{day.sales_count} entrega(s) · {formatMoney(day.total)}</p>
              {day.sales_count > 0 && <p className="deliveries-hint">{daySummary(day.routes.flatMap(route => route.sales).map(sale => results.get(sale.sale_id)?.status))}</p>}
              {day.sales_count > 0 && <LoadList date={day.date} />}
              {day.routes.length === 0 && <p className="deliveries-hint">Sin rutas ni entregas.</p>}
              {day.routes.map(route => (
                <div key={route.route_id ?? 'loose'} className="deliveries-routecard">
                  <strong>{route.name}</strong>
                  <small>{route.route_id === null ? 'Sin entregador' : route.driver_name ?? 'Sin entregador'}</small>
                  <small>{route.sales_count} venta(s) · {formatMoney(route.total)}{route.route_id !== null && ` · ${route.stops} tienda(s) en ruta`}</small>
                  <ul>
                    {route.sales.map(sale => (
                      <li key={sale.sale_id}>
                        #{sale.sale_id} {sale.customer_name ?? 'Sin cliente'} · {formatMoney(sale.total)}
                        <ResultBadge result={results.get(sale.sale_id)} />
                        {results.get(sale.sale_id)?.status === 'not_delivered'
                          ? <small className="deliveries-note">Se vuelve a intentar la semana siguiente</small>
                          : <button type="button" className="btn" disabled={act.pending} onClick={() => void save(sale.sale_id, null, null)}>Quitar entrega</button>}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
      {overdue.length > 0 && (
        <>
          <h2 className="deliveries-subtitle">Entregas sin marcar ({overdue.length})</h2>
          <p className="deliveries-hint">Si ya se entregó, márcala aquí. Si cobraron algo, regístralo en Cuentas.</p>
          <table className="deliveries-table">
            <thead><tr><th>Venta</th><th>Era para</th><th>Cliente</th><th>Total</th><th /></tr></thead>
            <tbody>
              {overdue.map(item => (
                <tr key={item.sale_id}>
                  <td>#{item.sale_id}</td>
                  <td>{dayLabel(item.delivery_date)}</td>
                  <td>{item.customer_name ?? 'Sin cliente'}</td>
                  <td>{formatMoney(item.total)}</td>
                  <td>
                    <span className="deliveries-actions">
                      <button type="button" className="btn" disabled={act.pending} onClick={() => void act.run(async () => {
                        await markDeliveryDone(item.sale_id);
                        await load();
                        return `Venta #${item.sale_id} marcada como entregada`;
                      })}>Marcar entregada</button>
                      <button type="button" className="btn" disabled={act.pending} onClick={() => void save(item.sale_id, null, null)}>Quitar entrega</button>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      <h2 className="deliveries-subtitle">Ventas recientes sin día de entrega</h2>
      {pendingSales.length > 0 && (
        <div className="deliveries-actions">
          <button type="button" className="btn btn-primary" disabled={act.pending} onClick={() => void scheduleAll()}>Programar todas según la ruta</button>
          <span className="deliveries-hint">Cada venta de la última semana queda para el siguiente día de ruta de su tienda.</span>
        </div>
      )}
      {pendingSales.length === 0 ? (
        <p className="deliveries-hint">No hay ventas de los últimos 60 días pendientes de programar.</p>
      ) : (
        <table className="deliveries-table">
          <thead><tr><th>Venta</th><th>Fecha</th><th>Cliente</th><th>Total</th><th>Entrega</th></tr></thead>
          <tbody>
            {pendingSales.map(sale => (
              <tr key={sale.sale_id}>
                <td>#{sale.sale_id}</td>
                <td>{new Date(sale.created_at).toLocaleDateString('es-CO')}</td>
                <td>{sale.customer_name ?? 'Sin cliente'}</td>
                <td>{formatMoney(sale.total)}</td>
                <td>
                  {assign?.saleId === sale.sale_id ? (
                    <span className="deliveries-actions">
                      <select className="form-input" aria-label="Día de entrega" value={assign.weekday}
                        onChange={event => setAssign({ ...assign, weekday: Number(event.target.value), routeId: '' })}>
                        {WEEKDAYS.map(day => <option key={day.value} value={day.value}>{day.label} {dayLabel(dateInWeek(monday, day.value))}</option>)}
                      </select>
                      <select className="form-input" aria-label="Ruta" value={assign.routeId}
                        onChange={event => setAssign({ ...assign, routeId: event.target.value })}>
                        <option value="">Sin ruta</option>
                        {routesOf(assign.weekday).map(route => (
                          <option key={route.id} value={route.id}>{route.name}{route.driver_name ? ` · ${route.driver_name}` : ''}</option>
                        ))}
                      </select>
                      <button type="button" className="btn" disabled={act.pending} onClick={() => {
                          let chosen = dateInWeek(monday, assign.weekday);
                          // Nunca una fecha ya pasada: desaparecería sin llegar al celular.
                          while (chosen < todayLocal()) chosen = addDays(chosen, 7);
                          void save(sale.sale_id, chosen, assign.routeId ? Number(assign.routeId) : null);
                        }}>Guardar</button>
                      <button type="button" className="btn" onClick={() => setAssign(null)}>Cancelar</button>
                    </span>
                  ) : (
                    <span className="deliveries-actions">
                      <button type="button" className="btn" onClick={() => {
                        const own = routes.find(route => route.is_active && route.stops.some(stop => stop.customer_id === sale.customer_id));
                        setAssign({ saleId: sale.sale_id, weekday: own?.weekday ?? 1, routeId: own ? String(own.id) : '' });
                      }}>Programar</button>
                      {sale.customer_id != null && routes.some(route => route.is_active) && (
                        <select className="form-input" aria-label={`Añadir la tienda de la venta ${sale.sale_id} a una ruta`} value=""
                          disabled={act.pending} onChange={event => void addToRoute(sale.sale_id, Number(event.target.value))}>
                          <option value="">Añadir tienda a ruta…</option>
                          {routes.filter(route => route.is_active).map(route => (
                            <option key={route.id} value={route.id}>{weekdayLabel(route.weekday)} · {route.name}</option>
                          ))}
                        </select>
                      )}
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
