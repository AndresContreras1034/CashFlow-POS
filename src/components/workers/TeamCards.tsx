import { TechDetail } from '../ui/TechDetail';
import { useState } from 'react';
import { useAction } from '../../hooks/useAction';
import { ActionSpinner, ActionStatus } from '../ui/ActionButton';
import { deleteFieldWorker, type PhoneLink } from '../../services/fieldTeam.service';
import { ago, phoneStatus, toneOf } from './phoneStatus';
import { useSettings } from '../../context/AppContext';
import { buildWorkerSetup, workerSetupFileName } from '../../utils/workerSetup';
import type { WorkerProfile, WorkdayExport } from '../../types/workforce';
import { formatMoney } from '../../utils/format';
import { getWorkerRouteColor, storesOf, type RouteStore } from '../../utils/routes';
import { consolidate, formatPercent } from '../../utils/workday';
import { addDays, buildCoverage, workdayDate, type SyncState } from '../../utils/workdaySync';
import { LinkPhoneButton } from './LinkPhoneButton';
import './TeamCards.css';

interface Props {
  workers: WorkerProfile[];
  workdays: WorkdayExport[];
  state: SyncState;
  stores: RouteStore[];
  phones: PhoneLink[];
  onChanged: () => Promise<void>;
  onEdit: (workerId: string) => void;
  onOpenDay: (workerId: string, date: string) => void;
  onManageStores: (workerId: string) => void;
  onCreate: () => void;
}

const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map(part => part[0]?.toLocaleUpperCase()).join('');
const shortDate = (date: string) => `${date.slice(8, 10)}/${date.slice(5, 7)}`;
const DAY_LABEL = {
  on_time: 'recibida', late: 'llegó tarde', missing: 'falta', excused: 'no trabajó', off: 'domingo', today: 'en curso',
} as const;

export function TeamCards({ workers, workdays, state, stores, phones, onChanged, onEdit, onOpenDay, onManageStores, onCreate }: Props) {
  const { settings } = useSettings();
  const [setupNotice, setSetupNotice] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [transferTo, setTransferTo] = useState('');
  const act = useAction({ errorPrefix: 'No se pudo eliminar', successHideMs: 15000 });
  const busy = act.pending;

  const remove = async (worker: WorkerProfile, storeCount: number) => {
    setSetupNotice(null);
    await act.run(async () => {
      try {
        const result = await deleteFieldWorker(worker.id, storeCount > 0 ? transferTo : null);
        setRemoving(null);
        return `${worker.name} ${result.deleted ? 'se eliminó' : 'se dio de baja (tenía jornadas recibidas)'}.`
          + (result.moved_stores ? ` Tiendas traspasadas: ${result.moved_stores}.` : '');
      } finally {
        await onChanged();
      }
    });
  };

  const downloadSetup = (worker: { id: string; name: string }) => {
    if (!settings) return;
    const content = JSON.stringify(buildWorkerSetup(worker, settings), null, 2);
    const url = URL.createObjectURL(new Blob([content], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = workerSetupFileName(worker);
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
    setSetupNotice(`Se generó ${link.download}. Envíaselo a ${worker.name} para que lo cargue en su celular.`);
  };

  if (workers.length === 0) {
    return (
      <div className="workers-empty">
        {setupNotice && <p className="sync-notice" role="status">{setupNotice}</p>}
        <ActionStatus state={act.state} message={act.message} pendingText="Eliminando…" />
        <strong>Todavía no hay trabajadores.</strong>
        <button type="button" className="workers-button workers-button--primary" onClick={onCreate}>Crear el primero</button>
      </div>
    );
  }
  const rows = buildCoverage(workers, workdays, state, state.today, 8);
  const since = addDays(state.today, -7);
  const online = workers.filter(worker => toneOf(phones.find(item => item.worker_id === worker.id)) === 'on').length;

  return (
    <div className="team">
      {setupNotice && <p className="sync-notice" role="status" style={{ gridColumn: '1 / -1' }}>{setupNotice}</p>}
      <div style={{ gridColumn: '1 / -1' }}><ActionStatus state={act.state} message={act.message} banner pendingText="Eliminando…" /></div>
      <p className="team-summary">{online} de {workers.length} celulares en línea</p>
      {rows.map(({ worker, cells, missing }, index) => {
        const own = workdays.filter(item => item.worker.id === worker.id);
        const week = consolidate(own.filter(item => workdayDate(item) >= since));
        const lastDate = own.map(workdayDate).sort().pop();
        const storeCount = storesOf(stores, worker.id).length;
        const isNew = own.length === 0;
        const phone = phones.find(item => item.worker_id === worker.id);
        const others = workers.filter(item => item.id !== worker.id);
        return (
          <article className="team-card" key={worker.id}>
            <header>
              <span className="team-avatar" style={{ backgroundColor: getWorkerRouteColor(worker, index) }}>{initials(worker.name)}</span>
              <div>
                <h2>{worker.name}</h2>
                <p>{worker.role} · {storeCount} tiendas · ID {worker.id}</p>
              </div>
              <span className={`team-status ${isNew ? 'team-status--new' : missing.length > 0 ? 'team-status--pending' : ''}`}>
                {isNew ? 'Sin jornadas' : missing.length > 0 ? `${missing.length} día(s) pendiente(s)` : 'Al día (10 días)'}
              </span>
            </header>

            <div className="team-phone">
              <span
                className={`team-phone__state team-phone__state--${toneOf(phone)}`}
                title={phone ? new Date(phone.last_seen_ms).toLocaleString('es-CO') : undefined}
              >
                <i aria-hidden="true" />{phoneStatus(phone)}
              </span>
              {phone?.location && (
                <TechDetail><span>📍 Ubicación {ago(phone.location.captured_at_ms)} (±{Math.round(phone.location.accuracy_m)} m)</span></TechDetail>
              )}
              {phone && storeCount === 0 && <span className="team-phone__hint">Sin tiendas asignadas</span>}
            </div>

            {phone?.live?.day === state.today && (phone.live.sales.length > 0 || phone.live.visits.length > 0) && (
              <div className="team-live">
                <strong>
                  Hoy en vivo: {phone.live.sales.length} venta(s) · {formatMoney(phone.live.sales.reduce((sum, sale) => sum + sale.total, 0))}
                </strong>
                <ul>
                  {[
                    ...phone.live.sales.map(sale => ({ at: sale.at, store: sale.store, detail: formatMoney(sale.total), bought: true })),
                    // La visita con venta ya sale como venta.
                    ...phone.live.visits.filter(visit => visit.outcome !== 'invoiced')
                      .map(visit => ({ at: visit.at, store: visit.store, detail: 'Sin venta', bought: false })),
                  ].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 6).map(item => (
                    <li key={`${item.at}-${item.detail}`}>
                      <time>{new Date(item.at).toLocaleTimeString('es-CO', { hour: 'numeric', minute: '2-digit' })}</time>
                      <span>{item.store || 'Sin tienda'}</span>
                      <b className={item.bought ? '' : 'team-live__none'}>{item.detail}</b>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <dl className="team-metrics">
              <div><dt>Vendido en 7 días</dt><dd>{formatMoney(week.salesTotal)}</dd></div>
              <div><dt>Visitas</dt><dd>{week.visits}</dd></div>
              <div><dt>Visitas con venta</dt><dd>{week.visits > 0 ? formatPercent(week.conversion) : '—'}</dd></div>
            </dl>

            <div className="team-week" aria-label={`Jornadas recientes de ${worker.name}`}>
              {cells.map(cell => (
                <button
                  type="button"
                  key={cell.date}
                  className={`team-day team-day--${cell.status}`}
                  disabled={cell.workdays.length === 0}
                  title={`${shortDate(cell.date)}: ${DAY_LABEL[cell.status]}`}
                  aria-label={`${shortDate(cell.date)}: ${DAY_LABEL[cell.status]}`}
                  onClick={() => onOpenDay(worker.id, cell.date)}
                >
                  {cell.date.slice(8, 10)}
                </button>
              ))}
            </div>

            <footer>
              <button
                type="button"
                className="workers-button workers-button--primary"
                disabled={!lastDate}
                onClick={() => lastDate && onOpenDay(worker.id, lastDate)}
              >
                {lastDate ? `Ver recorrido del ${shortDate(lastDate)}` : 'Sin recorridos'}
              </button>
              <button type="button" className="workers-button" onClick={() => onManageStores(worker.id)}>
                Ver sus tiendas
              </button>
              <button type="button" className="workers-button" onClick={() => onEdit(worker.id)}>Editar</button>
              <LinkPhoneButton workerId={worker.id} workerName={worker.name} />
              <details className="team-more">
                <summary className="workers-button" aria-label={`Más acciones de ${worker.name}`}>Más ⋯</summary>
                <div>
                  <button type="button" className="workers-button" onClick={() => downloadSetup(worker)}>Generar archivo de configuración</button>
                  <button
                    type="button"
                    className="workers-button team-danger"
                    onClick={event => {
                      event.currentTarget.closest('details')?.removeAttribute('open');
                      setRemoving(worker.id);
                      setTransferTo('');
                    }}
                  >
                    Eliminar trabajador
                  </button>
                </div>
              </details>
            </footer>

            {removing === worker.id && (
              <div className="team-confirm">
                {storeCount > 0 && (
                  <label>
                    Pasar sus {storeCount} tiendas a{' '}
                    <select value={transferTo} onChange={event => setTransferTo(event.target.value)}>
                      <option value="">Elige…</option>
                      {others.map(item => <option key={item.id} value={item.id}>{item.name} ({item.id})</option>)}
                    </select>
                  </label>
                )}
                <button
                  type="button"
                  className="workers-button team-danger"
                  disabled={busy || (storeCount > 0 && !transferTo)}
                  onClick={() => void remove(worker, storeCount)}
                >
                  {busy ? <ActionSpinner /> : null} Sí, eliminar a {worker.name}
                </button>
                <button type="button" className="workers-button" onClick={() => setRemoving(null)}>Cancelar</button>
              </div>
            )}
          </article>
        );
      })}
    </div>
  );
}
