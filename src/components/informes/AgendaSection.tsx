import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { EmptyState } from '../ui/EmptyState';
import { Skeleton } from '../ui/Skeleton';
import { errorMessage } from '../../utils/audit';
import { colombiaDay } from '../../utils/liveDay';
import { isMobileApp } from '../../utils/mobileMode';
import type { RouteStore } from '../../utils/routeStores';
import {
  AGENDA_CHANGED, getAgenda, getCapabilities, listDeliveryResults, listReports, listTaskDone, salesByDayStore, setTaskDone,
  ACTIVITY_EVENT, saleByInvoice,
} from '../../services/mobileApp.service';
import {
  buildAgendaView, countEntries, dayName, itemsOfDay, makeProgress, taskMark, visitMark, weekdayNumber,
  type Agenda, type AgendaItem, type AgendaProgress,
} from '../../utils/agenda';
import { agendaQualityText, loadAgendaQuality, loadAgendaStatus } from '../../utils/agendaStatus';
import { loadRejectedDeliveries, type DeliveryResultState } from '../../utils/deliveryStates';
import type { DeliveryResultRecord } from '../../utils/deliveryResults';
import { addDays, dayNumber, weekDays, weekStart, weekdayLabel } from '../../utils/weekReport';
import { bogotaDate } from '../../utils/mobileWorkday';
import { DeliveryActions } from './DeliveryActions';
import { CloseSummaryCard, DeliveryDetail, TruckLoadCard } from './DeliveryDetail';
import './agenda.css';

export interface AgendaData {
  agenda: Agenda;
  firstDay: string;
  progress: AgendaProgress;
  deliveries: DeliveryResultRecord[];
  /** Entregas que el PC no pudo guardar, por id de resultado (H-05). */
  pcStates?: Record<string, DeliveryResultState>;
  /** El PC declaró `deliveryDetail` (QOE-10): detalle del pedido, Llamar/Maps y entrega parcial. Ausente = apagado. */
  detailOn?: boolean;
}

async function loadAgendaData(workerId: string, today: string): Promise<AgendaData | null> {
  const stored = await getAgenda(workerId);
  if (!stored) return null;
  const monday = weekStart(today);
  const sunday = addDays(monday, 6);
  const [sales, reports, tasks, deliveries, capabilities] = await Promise.all([
    salesByDayStore(monday, today),
    listReports(workerId, monday),
    listTaskDone(monday, sunday),
    listDeliveryResults(workerId, monday),
    getCapabilities(),
  ]);
  const visitMarks = new Set<string>();
  for (const sale of sales) if (sale.storeId) visitMarks.add(visitMark(sale.day, sale.storeId));
  for (const report of reports) {
    if (report.report_date >= monday && report.report_date <= today) visitMarks.add(visitMark(report.report_date, report.store_id));
  }
  const taskMarks = new Set(tasks.map(task => taskMark(task.entry_id, task.day)));
  return {
    agenda: stored.agenda, firstDay: stored.firstDay, deliveries, pcStates: loadRejectedDeliveries(), detailOn: capabilities.deliveryDetail,
    progress: makeProgress({ visitMarks, taskMarks, deliveries }),
  };
}

/** Texto plano de la entrada: nunca se interpreta como HTML. */
function titleOf(item: AgendaItem, stores: RouteStore[]): string {
  const { entry } = item;
  if (entry.kind === 'task') return entry.text ?? '';
  const store = entry.storeId ? stores.find(candidate => candidate.id === entry.storeId) : undefined;
  return entry.storeName ?? store?.name ?? (entry.kind === 'delivery' ? 'Entrega' : 'Tienda');
}

function ItemRow({ item, today, stores, role, workerId, deliveries, pcStates, onTask, detailOn = false }: {
  item: AgendaItem; today: string; stores: RouteStore[]; role: Agenda['role']; workerId: string;
  deliveries: DeliveryResultRecord[]; pcStates?: Record<string, DeliveryResultState>; onTask: (item: AgendaItem) => void; detailOn?: boolean;
}) {
  const { entry } = item;
  const store = entry.storeId ? stores.find(candidate => candidate.id === entry.storeId) : undefined;
  const title = titleOf(item, stores);
  const sub = entry.kind === 'delivery'
    ? [entry.saleRef ? `Pedido ${entry.saleRef}` : null, store ? `${store.address}, ${store.municipality}` : null].filter(Boolean).join(' · ')
    : entry.kind === 'visit' && store ? `${store.address}, ${store.municipality}` : '';

  if (entry.kind === 'delivery') {
    return (
      <li className={`agenda-item agenda-item--delivery${item.done ? ' is-done' : ''}`}>
        <span className="agenda-item__main"><strong>{title}</strong>{sub && <small>{sub}</small>}</span>
        {entry.amountDue !== undefined && entry.amountDue > 0 && <AmountDue cents={entry.amountDue} />}
        {detailOn && <DeliveryDetail entry={entry} />}
        {/* El PC solo manda entregas a quien entrega: quien vende un día y entrega otro también las marca. */}
        <DeliveryActions item={item} workerId={workerId} results={deliveries} locked={item.day > today} pcStates={pcStates} detailOn={detailOn} />
        {store && item.day <= today && (
          <ExtraSale saleRef={entry.saleRef} storeId={entry.storeId as string} title={title} />
        )}
      </li>
    );
  }
  if (entry.kind === 'task') {
    return (
      <li className={`agenda-item${item.done ? ' is-done' : ''}`}>
        <button
          type="button" className="agenda-check" role="checkbox" aria-checked={item.done}
          disabled={item.day > today} onClick={() => onTask(item)}
        >
          <span className="agenda-check__box" aria-hidden="true">{item.done ? '✓' : ''}</span>
          <span className="agenda-item__main"><strong>{title}</strong><small>{item.done ? 'Hecho (solo en este celular)' : 'Pendiente'}</small></span>
        </button>
      </li>
    );
  }
  // Visita: toca para vender/visitar con el flujo de siempre.
  const sellable = role !== 'deliverer' && item.day <= today && !!store;
  const body = (
    <>
      <span className="agenda-item__main"><strong>{title}</strong>{sub && <small>{sub}</small>}</span>
      <span className={`agenda-badge${item.done ? ' agenda-badge--done' : ''}`}>{item.done ? 'Hecha' : 'Pendiente'}</span>
    </>
  );
  return (
    <li className={`agenda-item${item.done ? ' is-done' : ''}`}>
      {sellable
        ? <Link className="agenda-link" to={`/sales?store=${encodeURIComponent(entry.storeId as string)}`} aria-label={`${title}: iniciar venta`}>{body}</Link>
        : <div className="agenda-link agenda-link--static">{body}</div>}
    </li>
  );
}

/**
 * Lo que la tienda pide al entregar se le da en el momento y entra en la factura de esa entrega. Solo si la vendió
 * otro equipo (no hay factura aquí que editar) se hace una venta aparte.
 */
function ExtraSale({ saleRef, storeId, title }: { saleRef?: string; storeId: string; title: string }) {
  const [own, setOwn] = useState<{ id: number; total: number } | null>(null);
  useEffect(() => {
    if (!saleRef || !isMobileApp()) return undefined;
    let live = true;
    saleByInvoice(saleRef).then(found => { if (live) setOwn(found); }).catch(() => { if (live) setOwn(null); });
    return () => { live = false; };
  }, [saleRef]);
  if (!own) {
    return <Link className="informes-btn agenda-btn" to={`/sales?store=${encodeURIComponent(storeId)}`} aria-label={`${title}: venta adicional`}>Venta adicional</Link>;
  }
  return (
    <>
      <small className="informes-hint">Factura: {new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 }).format(own.total / 100)}</small>
      <Link className="informes-btn agenda-btn" to={`/sales-history?editar=${own.id}`} aria-label={`${title}: agregar a esta factura`}>Agregar a esta factura</Link>
    </>
  );
}

function AmountDue({ cents }: { cents: number }) {
  return <span className="agenda-amount informes-num">A cobrar {new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 }).format(cents / 100)}</span>;
}

function Group({ title, count, children, tone }: { title: string; count: number; children: React.ReactNode; tone?: 'warn' }) {
  return (
    <section className={`informes-card agenda-group${tone ? ` agenda-group--${tone}` : ''}`} aria-label={title}>
      <h2>{title} <span className="agenda-count informes-num">{count}</span></h2>
      {children}
    </section>
  );
}

export function AgendaSection({ worker, stores }: { worker: { id: string; name: string }; stores: RouteStore[] }) {
  const today = colombiaDay(Date.now());
  const [data, setData] = useState<AgendaData | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState(today);
  const [status] = useState(loadAgendaStatus);
  const [quality] = useState(loadAgendaQuality);

  const load = useCallback(() => {
    void loadAgendaData(worker.id, today)
      .then(loaded => { setData(loaded); setError(null); })
      .catch(cause => setError(errorMessage(cause)));
  }, [worker.id, today]);

  useEffect(() => {
    if (!isMobileApp()) return undefined;
    load();
    globalThis.addEventListener(AGENDA_CHANGED, load);
    globalThis.addEventListener(ACTIVITY_EVENT, load);
    return () => { globalThis.removeEventListener(AGENDA_CHANGED, load); globalThis.removeEventListener(ACTIVITY_EVENT, load); };
  }, [load]);

  const toggleTask = (item: AgendaItem) => {
    void setTaskDone(item.entry.id, item.day, !item.done).catch(cause => setError(errorMessage(cause)));
  };

  if (!isMobileApp()) {
    return <EmptyState className="informes-empty" icon="📱" title="Disponible en la app del celular" hint="La agenda se descarga en el celular desde la carpeta de Drive." />;
  }
  if (data === undefined && !error) return <Skeleton rows={4} label="Cargando mi agenda" className="informes-skeleton" />;
  return (
    <AgendaBody
      data={data ?? null} today={today} selected={selected} onSelect={setSelected} stores={stores}
      workerId={worker.id} onTask={toggleTask} error={error} statusError={status?.error ?? null}
      qualityNote={agendaQualityText(quality)}
    />
  );
}

/** La pantalla ya con sus datos (se puede dibujar sin base de datos). */
export function AgendaBody({ data, today, selected, onSelect, stores, workerId, onTask, error = null, statusError = null, qualityNote = null }: {
  data: AgendaData | null; today: string; selected: string; onSelect: (day: string) => void; stores: RouteStore[];
  workerId: string; onTask: (item: AgendaItem) => void; error?: string | null; statusError?: string | null;
  /** «N entradas de agenda dañadas omitidas» (H-21). */
  qualityNote?: string | null;
}) {
  const view = useMemo(
    () => (data ? buildAgendaView(data.agenda, today, data.progress, data.firstDay) : null),
    [data, today],
  );
  const status = statusError ? { error: statusError } : null;
  const statusNote = status && (
    <p className="informes-note informes-note--warn" role="status">
      No se pudo leer la agenda nueva del PC ({status.error}). Se muestra la última que llegó bien.
    </p>
  );
  const qualityBox = qualityNote && (
    <p className="informes-note informes-note--warn" role="status">{qualityNote}</p>
  );
  if (!data || !view) {
    return (
      <div className="informes-stack informes-enter">
        {error && <p className="informes-message informes-message--error" role="alert">{error}</p>}
        {statusNote}
        {qualityBox}
        <EmptyState className="informes-empty" icon="🗓️" title="Tu oficina aún no te asignó agenda" hint="Cuando la oficina publique tu agenda semanal, aparecerá aquí sola. Mientras tanto, todo lo demás funciona igual." />
      </div>
    );
  }

  const { agenda } = data;
  const days = weekDays(weekStart(today));
  const isToday = selected === today;
  const selectedItems = isToday ? view.today : itemsOfDay(agenda, selected, today, data.progress);
  // El cobro de hoy de una entrega atrasada también es plata de hoy.
  const collectedLate = days.filter(day => day < today).flatMap(day => itemsOfDay(agenda, day, today, data.progress))
    .filter(item => item.entry.kind === 'delivery' && data.deliveries.some(result =>
      result.saleId === item.entry.saleId && result.entryDay === item.day && bogotaDate(result.at) === today));
  const rowProps = { today, stores, role: agenda.role, workerId, deliveries: data.deliveries, pcStates: data.pcStates, onTask, detailOn: data.detailOn === true };
  const noun = agenda.role === 'deliverer' ? 'entregas' : 'pendientes';
  const pendingToday = view.today.filter(item => !item.done).length;
  const renderList = (items: AgendaItem[]) => (
    <ul className="agenda-list" aria-label="Pendientes">
      {items.map(item => <ItemRow key={`${item.day}-${item.entry.id}`} item={item} {...rowProps} />)}
    </ul>
  );

  return (
    <div className="informes-stack informes-enter">
      {error && <p className="informes-message informes-message--error" role="alert">{error}</p>}
      {statusNote}{qualityBox}
      <nav className="agenda-days" aria-label="Días de la semana">
        {days.map(day => {
          const count = agenda.weeks[String(weekdayNumber(day))]?.length ?? 0;
          return (
            <button
              key={day} type="button" className={`agenda-day${day === selected ? ' is-selected' : ''}${day === today ? ' is-today' : ''}`}
              aria-pressed={day === selected} aria-label={`${dayName(day)} ${dayNumber(day)}, ${count} ${count === 1 ? 'pendiente' : 'pendientes'}`}
              onClick={() => onSelect(day)}
            >
              <span>{weekdayLabel(day)}</span><b className="informes-num">{dayNumber(day)}</b>
              <i className="informes-num" aria-hidden="true">{count > 0 ? count : '·'}</i>
            </button>
          );
        })}
      </nav>
      {!isToday && (
        <button type="button" className="informes-link" onClick={() => onSelect(today)}>Volver a hoy</button>
      )}

      {countEntries(agenda) === 0 ? (
        <EmptyState className="informes-empty" icon="🗓️" title="Tu agenda está vacía" hint="La oficina publicó tu agenda sin pendientes todavía." />
      ) : (
        <>
          {isToday && view.overdue.length > 0 && (
            <Group title="Atrasado" count={view.overdue.length} tone="warn">
              <p className="informes-hint">De días anteriores de esta semana que no se cumplieron. Puedes hacerlos hoy.</p>
              <ul className="agenda-list" aria-label="Atrasado">
                {view.overdue.map(item => (
                  <li key={`${item.day}-${item.entry.id}`} className="agenda-overdue-wrap">
                    <span className="agenda-overday">{dayName(item.day)}</span>
                    <ul className="agenda-list"><ItemRow item={item} {...rowProps} /></ul>
                  </li>
                ))}
              </ul>
            </Group>
          )}
          {isToday && data.detailOn === true && view.today.some(item => item.entry.kind === 'delivery') && <TruckLoadCard items={view.today} results={data.deliveries} />}
          <Group title={isToday ? 'Hoy' : `${dayName(selected)} ${dayNumber(selected)}`} count={selectedItems.length}>
            {isToday && selectedItems.length > 0 && (
              <p className="informes-hint informes-num" role="status">{pendingToday === 0 ? `Terminaste tus ${noun} de hoy.` : `Faltan ${pendingToday} de ${selectedItems.length}.`}</p>
            )}
            {selectedItems.length === 0
              ? <p className="informes-hint">Nada programado para este día.</p>
              : renderList(selectedItems)}
          </Group>
          {isToday && [...view.today, ...collectedLate].some(item => item.entry.kind === 'delivery') && <CloseSummaryCard items={[...view.today, ...collectedLate]} results={data.deliveries} />}
          {isToday && view.tomorrow.length > 0 && (
            <Group title={`Mañana · ${dayName(view.tomorrowDay)}`} count={view.tomorrow.length}>
              <p className="informes-hint">Vista previa: se hace mañana.</p>
              <ul className="agenda-list agenda-list--preview" aria-label="Mañana">
                {view.tomorrow.map(item => <ItemRow key={`${item.day}-${item.entry.id}`} item={item} {...rowProps} />)}
              </ul>
            </Group>
          )}
        </>
      )}
      <p className="informes-hint">Agenda de la oficina, actualizada el {agenda.updatedAt.slice(0, 10)}. Los pendientes de texto se marcan solo en este celular.</p>
    </div>
  );
}
