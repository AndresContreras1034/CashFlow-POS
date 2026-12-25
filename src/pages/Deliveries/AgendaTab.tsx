import { useCallback, useEffect, useMemo, useState } from 'react';
import { EmptyState } from '../../components/ui/EmptyState';
import { Skeleton } from '../../components/ui/Skeleton';
import { ActionStatus } from '../../components/ui/ActionButton';
import { useAction } from '../../hooks/useAction';
import {
  copyAgendaDay, getAgendaOverview, getWorkerAgenda, linkAgendaDriver, saveAgendaDay,
  type AgendaDay, type AgendaOverview, type AgendaView, type DayRole, setWorkerDayRole,
} from '../../services/agenda.service';
import { assignRouteStore, listRouteStores } from '../../services/fieldTeam.service';
import type { RouteStore } from '../../utils/routes';
import {
  addableStores, addSummary, filterAddable, municipalitiesOf, planAddStores, type AddableStore,
} from '../../utils/agendaStores';
import { WEEKDAYS, moveItem, weekdayLabel } from '../../utils/deliveries';
import { DAY_ROLE_LABELS, checkTask, dayRoleWarnings, effectiveDayRole, reorder, resultLabel, resultTone, summarizeDay, toInput } from '../../utils/agenda';
import { formatMoney } from '../../utils/format';
import './Agenda.css';

const errorText = (error: unknown): string =>
  typeof error === 'string' ? error : error instanceof Error ? error.message : 'No se pudo completar la acción.';

const dayLabel = (date: string): string =>
  new Date(`${date}T12:00:00`).toLocaleDateString('es-CO', { day: 'numeric', month: 'short' });

/** `w:<id>` = trabajador del celular; `d:<id>` = entregador sin celular vinculado. */
type Subject = string;

export default function AgendaTab() {
  const [overview, setOverview] = useState<AgendaOverview | null>(null);
  const [subject, setSubject] = useState<Subject>('');
  const [view, setView] = useState<AgendaView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const act = useAction({ errorPrefix: 'No se pudo guardar la agenda' });
  const busy = act.pending;

  const loadOverview = useCallback(async () => {
    try {
      const data = await getAgendaOverview();
      setOverview(data);
      setSubject(current => current || (data.workers[0] ? `w:${data.workers[0].id}` : data.drivers[0] ? `d:${data.drivers[0].id}` : ''));
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  }, []);
  useEffect(() => { void loadOverview(); }, [loadOverview]);

  const loadView = useCallback(async () => {
    if (!subject) { setView(null); return; }
    const [kind, id] = [subject.slice(0, 1), subject.slice(2)];
    try {
      setView(await getWorkerAgenda(kind === 'w' ? id : null, kind === 'd' ? Number(id) : null));
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  }, [subject]);
  useEffect(() => { setView(null); void loadView(); }, [loadView]);

  const run = (action: () => Promise<unknown>, after?: () => Promise<void>, okText = 'Agenda guardada') =>
    act.run(async () => {
      await action();
      setError(null);
      await loadView();
      await after?.();
      return okText;
    });

  const workerId = view?.worker_id ?? null;
  const saveDay = (day: AgendaDay, items: ReturnType<typeof toInput>[]) =>
    workerId ? run(() => saveAgendaDay(workerId, day.weekday, items)) : Promise.resolve();

  const [allStores, setAllStores] = useState<RouteStore[]>([]);
  const [storesFailed, setStoresFailed] = useState(false);
  const loadStores = useCallback(() => {
    listRouteStores().then(list => { setAllStores(list); setStoresFailed(false); }).catch(() => setStoresFailed(true));
  }, []);
  useEffect(() => { loadStores(); }, [subject, loadStores]);

  /** «Asignar y agregar»: primero asigna las libres (la agenda lo exige), luego guarda el día de una vez. */
  const addStores = (day: AgendaDay, ids: string[], toAssign: string[]) => {
    if (!workerId) return;
    void run(async () => {
      for (const id of toAssign) await assignRouteStore(id, workerId);
      const next = [
        ...day.items.map(toInput),
        ...ids.map(id => ({ id: null, kind: 'visit' as const, store_id: Number(id), text: null, active: true })),
      ];
      await saveAgendaDay(workerId, day.weekday, next);
      loadStores();
    }, undefined, addSummary(ids.length, toAssign.length));
  };

  const linkedDriver = overview?.workers.find(w => w.id === workerId)?.driver_id ?? null;
  const freeDrivers = useMemo(
    () => (overview?.drivers ?? []).filter(d => d.linked_worker_id === null || d.linked_worker_id === workerId),
    [overview, workerId],
  );

  if (overview === null && !error) return <Skeleton label="Cargando agenda…" rows={6} />;
  const nobody = overview !== null && overview.workers.length === 0 && overview.drivers.length === 0;

  return (
    <section className="deliveries-section agenda" aria-label="Agenda semanal">
      <p className="deliveries-hint">
        Qué le toca a cada trabajador cada día de la semana. Un cliente puede estar en varios días. Las entregas no se escriben aquí:
        salen de las rutas por día y de las ventas con entrega programada (hoy y los 6 días siguientes). Lo que guardes llega al
        celular en la siguiente sincronización con Drive.
      </p>
      {error && <p className="form-error" role="alert">{error}</p>}
      {storesFailed && (
        <p className="form-error" role="alert">
          No se pudo leer la lista de tiendas: «Agregar tiendas al día» puede salir vacía o incompleta.{' '}
          <button type="button" className="btn" onClick={loadStores}>Reintentar</button>
        </p>
      )}
      <ActionStatus state={act.state} message={act.message} banner pendingText="Guardando…" />
      {nobody && (
        <EmptyState
          title="Todavía no hay trabajadores ni entregadores"
          text="Crea un trabajador en la página Trabajadores o un entregador en la pestaña Entregadores y vuelve aquí."
          icon="🗓️"
        />
      )}
      {overview && !nobody && (
        <div className="deliveries-toolbar">
          <label className="agenda-pick">
            <span>Trabajador</span>
            <select className="form-input" value={subject} onChange={e => setSubject(e.target.value)} aria-label="Trabajador de la agenda">
              {overview.workers.length > 0 && (
                <optgroup label="Con celular (Trabajadores)">
                  {overview.workers.map(w => (
                    <option key={w.id} value={`w:${w.id}`}>{w.name}{w.driver_name ? ` · entregador ${w.driver_name}` : ''}</option>
                  ))}
                </optgroup>
              )}
              {overview.drivers.some(d => d.linked_worker_id === null) && (
                <optgroup label="Entregadores sin celular vinculado">
                  {overview.drivers.filter(d => d.linked_worker_id === null).map(d => (
                    <option key={d.id} value={`d:${d.id}`}>{d.name}</option>
                  ))}
                </optgroup>
              )}
            </select>
          </label>
          {workerId && overview.drivers.length > 0 && (
            <label className="agenda-pick">
              <span>Entregador vinculado</span>
              <select
                className="form-input"
                aria-label="Entregador vinculado a este trabajador"
                value={linkedDriver ?? ''}
                disabled={busy}
                onChange={e => {
                  const next = e.target.value ? Number(e.target.value) : null;
                  void run(async () => {
                    // Un trabajador lleva un solo entregador: se suelta el anterior antes de vincular otro.
                    if (linkedDriver !== null && linkedDriver !== next) await linkAgendaDriver(linkedDriver, null);
                    if (next !== null) await linkAgendaDriver(next, workerId);
                  }, loadOverview);
                }}
              >
                <option value="">Ninguno (solo vendedor)</option>
                {freeDrivers.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
            </label>
          )}
        </div>
      )}
      {view && !view.publishable && (
        <p className="deliveries-hint" role="note">
          Este entregador no tiene un trabajador vinculado, así que no usa el celular: aquí ves sus entregas, pero no se publica agenda.
          Para que la reciba, crea un trabajador y vincúlalo desde ese trabajador.
        </p>
      )}
      {view && view.publishable && view.assignable_stores.length === 0 && (
        <p className="deliveries-hint" role="note">
          Este trabajador no tiene tiendas asignadas: solo puedes agregar pendientes. Asigna tiendas en Trabajadores para poder agendar visitas.
        </p>
      )}
      {subject && view === null && !error && <Skeleton label="Cargando agenda…" rows={4} />}
      {view && (
        <div className="agenda-week">
          {view.days.map(day => (
            <DayCard
              key={day.weekday}
              day={day}
              view={view}
              busy={busy}
              onSave={items => void saveDay(day, items)}
              allStores={allStores}
              onAddStores={addStores}
              onRole={role => workerId && void run(async () => {
                const saved = await setWorkerDayRole(workerId, day.weekday, role);
                if (saved.warning) setError(saved.warning);
              }, undefined, `${weekdayLabel(day.weekday)}: ${DAY_ROLE_LABELS[role ?? '']}`)}
              onCopy={(to, replace) => workerId && void run(() => copyAgendaDay(workerId, day.weekday, to, replace), undefined, 'Día copiado')}
            />
          ))}
        </div>
      )}
    </section>
  );
}

export function DayCard({ day, view, busy, onSave, onCopy, onAddStores, allStores, onRole }: {
  day: AgendaDay;
  view: AgendaView;
  busy: boolean;
  onSave: (items: ReturnType<typeof toInput>[]) => void;
  onCopy: (to: number, replace: boolean) => void;
  /** Asigna (si hace falta) y agrega las tiendas al día en un solo paso. */
  onAddStores?: (day: AgendaDay, storeIds: string[], toAssign: string[]) => void;
  allStores?: readonly RouteStore[];
  /** Cambia el rol del día (`null` = como siempre). Sin esto no se muestra el selector. */
  onRole?: (role: DayRole | null) => void;
}) {
  const editable = view.publishable;
  const [store, setStore] = useState('');
  const [task, setTask] = useState('');
  const [taskError, setTaskError] = useState<string | null>(null);
  const [copyTo, setCopyTo] = useState('');
  const [replace, setReplace] = useState(false);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const inputs = day.items.map(toInput);
  const usedStores = new Set(day.items.map(item => item.store_id));
  const choices = view.assignable_stores.filter(s => !usedStores.has(s.customer_id));

  const addVisit = () => {
    if (!store) return;
    onSave([...inputs, { id: null, kind: 'visit', store_id: Number(store), text: null, active: true }]);
    setStore('');
  };
  const addTask = () => {
    const checked = checkTask(task);
    if ('error' in checked) { setTaskError(checked.error); return; }
    setTaskError(null);
    onSave([...inputs, { id: null, kind: 'task', store_id: null, text: checked.text, active: true }]);
    setTask('');
  };

  return (
    <div className="deliveries-daycard agenda-day" aria-label={weekdayLabel(day.weekday)}>
      <h3>{weekdayLabel(day.weekday)}</h3>
      {onRole && view.worker_id && (
        <div className="agenda-dayrole">
          <label>
            Hoy trabaja como{' '}
            <select className="form-input" aria-label={`Qué hace el ${weekdayLabel(day.weekday)}`} disabled={busy || !view.publishable}
              value={view.day_roles?.[String(day.weekday)] ?? ''}
              onChange={event => onRole((event.target.value || null) as DayRole | null)}>
              <option value="">{`Como siempre (${DAY_ROLE_LABELS[effectiveDayRole({ ...view, day_roles: {} }, day.weekday)]})`}</option>
              <option value="seller">Vendedor</option>
              <option value="deliverer" disabled={view.driver_id == null}>Entregador</option>
              <option value="both" disabled={view.driver_id == null}>Ambos</option>
            </select>
          </label>
          {dayRoleWarnings(view, day).map(text => <span key={text} className="agenda-chip agenda-chip--wait" role="note">{text}</span>)}
        </div>
      )}
      <p className="deliveries-hint">{summarizeDay(day)}</p>
      {day.deliveries.length > 0 && (
        <ul className="agenda-list agenda-list--deliveries" aria-label="Entregas del día">
          {day.deliveries.map(d => {
            const tone = resultTone(d.result_status ? { status: d.result_status } : null);
            return (
              <li key={d.sale_id}>
                <span>
                  <strong>📦 {d.sale_ref}</strong> {d.store_name ?? 'Sin cliente'}
                  <small> · {dayLabel(d.date)} · {d.route_name}{d.amount_due > 0 ? ` · cobrar ${formatMoney(d.amount_due)}` : ''}</small>
                </span>
                <span className={`agenda-chip agenda-chip--${tone}`}>
                  {resultLabel(d.result_status ? { status: d.result_status, reason: null } : null)}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {day.items.length > 0 && (
        <ol className="agenda-list" aria-label="Plantilla del día">
          {day.items.map((item, index) => (
            <li
              key={item.id}
              draggable={editable && !busy}
              onDragStart={() => setDragFrom(index)}
              onDragOver={event => event.preventDefault()}
              onDrop={() => { if (dragFrom !== null) onSave(reorder(inputs, dragFrom, index)); setDragFrom(null); }}
              onDragEnd={() => setDragFrom(null)}
            >
              <span className="agenda-item-text">
                {item.kind === 'visit' ? <>🏪 {item.store_name ?? `Tienda ${item.store_id}`}</> : <>📝 {item.text}</>}
              </span>
              {editable && (
                <span className="agenda-item-actions">
                  <button type="button" className="btn" disabled={busy || index === 0} aria-label={`Subir ${item.store_name ?? item.text ?? ''}`}
                    onClick={() => onSave(moveItem(inputs, index, -1))}>↑</button>
                  <button type="button" className="btn" disabled={busy || index === day.items.length - 1} aria-label={`Bajar ${item.store_name ?? item.text ?? ''}`}
                    onClick={() => onSave(moveItem(inputs, index, 1))}>↓</button>
                  <button type="button" className="btn" disabled={busy} aria-label={`Quitar ${item.store_name ?? item.text ?? ''}`}
                    onClick={() => onSave(inputs.filter((_, i) => i !== index))}>✕</button>
                </span>
              )}
            </li>
          ))}
        </ol>
      )}
      {day.items.length === 0 && day.deliveries.length === 0 && (
        <p className="deliveries-hint">{editable ? 'Nada asignado este día.' : 'Sin entregas programadas este día.'}</p>
      )}
      {editable && (
        <div className="agenda-add">
          <div className="deliveries-actions">
            <select className="form-input" aria-label={`Tienda a visitar el ${weekdayLabel(day.weekday)}`} value={store}
              disabled={busy || choices.length === 0} onChange={e => setStore(e.target.value)}>
              <option value="">{choices.length === 0 ? 'Sin tiendas por agregar' : 'Elegir tienda…'}</option>
              {choices.map(s => <option key={s.customer_id} value={s.customer_id}>{s.name}</option>)}
            </select>
            <button type="button" className="btn" disabled={busy || !store} onClick={addVisit}>＋ Visita</button>
          </div>
          <div className="deliveries-actions">
            <input className="form-input" aria-label={`Pendiente del ${weekdayLabel(day.weekday)}`} maxLength={300} value={task}
              placeholder="Ej.: cobrar factura a X" onChange={e => { setTask(e.target.value); setTaskError(null); }}
              onKeyDown={e => { if (e.key === 'Enter') addTask(); }} />
            <button type="button" className="btn" disabled={busy} onClick={addTask}>＋ Pendiente</button>
          </div>
          {taskError && <p className="form-error" role="alert">{taskError}</p>}
          {onAddStores && allStores && view.worker_id && (
            <AddStoresPicker
              day={day} busy={busy} workerId={view.worker_id} stores={allStores}
              usedStoreIds={new Set(day.items.map(item => item.store_id).filter((id): id is number => id !== null))}
              onAdd={onAddStores}
            />
          )}
          {day.items.length > 0 && (
            <div className="deliveries-actions">
              <select className="form-input" aria-label={`Copiar el ${weekdayLabel(day.weekday)} a`} value={copyTo}
                onChange={e => setCopyTo(e.target.value)}>
                <option value="">Copiar a…</option>
                {WEEKDAYS.filter(d => d.value !== day.weekday).map(d => <option key={d.value} value={d.value}>{d.label}</option>)}
              </select>
              <label className="deliveries-inline">
                <input type="checkbox" checked={replace} onChange={e => setReplace(e.target.checked)} /> Reemplazar
              </label>
              <button type="button" className="btn" disabled={busy || !copyTo}
                onClick={() => { onCopy(Number(copyTo), replace); setCopyTo(''); }}>Copiar</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Selector múltiple de tiendas para un día: búsqueda + municipio, todo en memoria (≤ cientos de tiendas). */
export function AddStoresPicker({ day, busy, workerId, stores, usedStoreIds, onAdd }: {
  day: AgendaDay;
  busy: boolean;
  workerId: string;
  stores: readonly RouteStore[];
  usedStoreIds: ReadonlySet<number>;
  onAdd: (day: AgendaDay, storeIds: string[], toAssign: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [municipality, setMunicipality] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const all = useMemo(() => addableStores(stores, workerId, usedStoreIds), [stores, workerId, usedStoreIds]);
  const shown = useMemo(() => filterAddable(all, query, municipality), [all, query, municipality]);
  const municipalities = useMemo(() => municipalitiesOf(all), [all]);
  const label = weekdayLabel(day.weekday);

  if (!open) {
    return (
      <div className="deliveries-actions">
        <button type="button" className="btn" disabled={busy || all.length === 0} onClick={() => setOpen(true)}>
          {all.length === 0 ? 'No hay tiendas por agregar' : 'Agregar tiendas al día…'}
        </button>
      </div>
    );
  }
  const toggle = (item: AddableStore) => setSelected(current => {
    const next = new Set(current);
    if (!next.delete(item.store.id)) next.add(item.store.id);
    return next;
  });
  const submit = () => {
    const plan = planAddStores(all, selected);
    if (plan.toVisit.length === 0) return;
    onAdd(day, plan.toVisit.map(String), plan.toAssign);
    setSelected(new Set());
    setOpen(false);
  };
  return (
    <div className="agenda-add-stores" role="group" aria-label={`Agregar tiendas al ${label}`}>
      <p className="deliveries-hint">
        Las tiendas «sin trabajador» se asignan a este trabajador al agregarlas. Las de otro trabajador no aparecen:
        se cambian en Trabajadores.
      </p>
      <div className="deliveries-actions">
        <input className="form-input" aria-label="Buscar tienda" placeholder="Buscar por nombre o dirección" value={query}
          onChange={e => setQuery(e.target.value)} />
        <select className="form-input" aria-label="Filtrar por municipio" value={municipality} onChange={e => setMunicipality(e.target.value)}>
          <option value="">Todos los municipios</option>
          {municipalities.map(m => <option key={m} value={m}>{m}</option>)}
        </select>
      </div>
      <ul className="agenda-list" aria-label="Tiendas por agregar">
        {shown.map(item => (
          <li key={item.store.id}>
            <label className="deliveries-inline">
              <input type="checkbox" checked={selected.has(item.store.id)} onChange={() => toggle(item)} />
              {' '}{item.store.name}
              <small> · {item.store.municipality}{item.owner === 'free' ? ' · sin trabajador' : ''}</small>
            </label>
          </li>
        ))}
        {shown.length === 0 && <li><small>Ninguna tienda coincide.</small></li>}
      </ul>
      <div className="deliveries-actions">
        <button type="button" className="btn" disabled={busy || selected.size === 0} onClick={submit}>
          Agregar {selected.size > 0 ? `${selected.size} ` : ''}al {label.toLowerCase()}
        </button>
        <button type="button" className="btn" onClick={() => { setOpen(false); setSelected(new Set()); }}>Cancelar</button>
      </div>
    </div>
  );
}
