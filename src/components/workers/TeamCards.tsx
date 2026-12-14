import { useState } from 'react';
import { useSettings } from '../../context/AppContext';
import { buildWorkerSetup, workerSetupFileName } from '../../utils/workerSetup';
import type { WorkerProfile, WorkdayExport } from '../../types/workforce';
import { formatMoney } from '../../utils/format';
import { getWorkerRouteColor, storesOf, type RouteStore } from '../../utils/routes';
import { consolidate, formatPercent } from '../../utils/workday';
import { addDays, buildCoverage, workdayDate, type SyncState } from '../../utils/workdaySync';
import './TeamCards.css';

interface Props {
  workers: WorkerProfile[];
  workdays: WorkdayExport[];
  state: SyncState;
  stores: RouteStore[];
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

export function TeamCards({ workers, workdays, state, stores, onEdit, onOpenDay, onManageStores, onCreate }: Props) {
  const { settings } = useSettings();
  const [setupNotice, setSetupNotice] = useState<string | null>(null);

  const downloadSetup = (worker: { id: string; name: string }) => {
    if (!settings) return;
    const content = JSON.stringify(buildWorkerSetup(worker, settings), null, 2);
    const url = URL.createObjectURL(new Blob([content], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = workerSetupFileName(worker.id);
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
    setSetupNotice(`Se generó ${link.download}. Envíaselo a ${worker.name} para que lo cargue en su celular.`);
  };

  if (workers.length === 0) {
    return (
      <div className="workers-empty">
        <strong>Todavía no hay trabajadores.</strong>
        <button type="button" className="workers-button workers-button--primary" onClick={onCreate}>Crear el primero</button>
      </div>
    );
  }
  const rows = buildCoverage(workers, workdays, state, state.today, 8);
  const since = addDays(state.today, -7);

  return (
    <div className="team">
      {setupNotice && <p className="sync-notice" role="status" style={{ gridColumn: '1 / -1' }}>{setupNotice}</p>}
      {rows.map(({ worker, cells, missing }, index) => {
        const own = workdays.filter(item => item.worker.id === worker.id);
        const week = consolidate(own.filter(item => workdayDate(item) >= since));
        const lastDate = own.map(workdayDate).sort().pop();
        const storeCount = storesOf(stores, worker.id).length;
        const isNew = own.length === 0;
        return (
          <article className="team-card" key={worker.id}>
            <header>
              <span className="team-avatar" style={{ backgroundColor: getWorkerRouteColor(worker, index) }}>{initials(worker.name)}</span>
              <div>
                <h2>{worker.name}</h2>
                <p>{worker.role} · {storeCount} tiendas</p>
              </div>
              <span className={`team-status ${isNew ? 'team-status--new' : missing.length > 0 ? 'team-status--pending' : ''}`}>
                {isNew ? 'Sin jornadas' : missing.length > 0 ? `${missing.length} día(s) pendiente(s)` : 'Al día'}
              </span>
            </header>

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
              <button type="button" className="workers-button" onClick={() => downloadSetup(worker)}>Generar archivo de configuración</button>
            </footer>
          </article>
        );
      })}
    </div>
  );
}
