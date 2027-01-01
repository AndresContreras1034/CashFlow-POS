import { useEffect, useMemo, useState } from 'react';
import { save } from '@tauri-apps/plugin-dialog';
import type { WorkerProfile } from '../../types/workforce';
import { useSettings } from '../../context/AppContext';
import { ActionButton } from '../ui/ActionButton';
import { loadWeekBoard } from '../../services/fieldTeam.service';
import { savePurchasePdf } from '../../services/purchases.service';
import { saveReportCsv } from '../../services/reports.service';
import { errorMessage } from '../../utils/audit';
import { toCsv } from '../../utils/csv';
import { formatMoney } from '../../utils/format';
import type { RouteStore } from '../../utils/routes';
import {
  bogotaToday, buildWeeklyClose, dayStateLabel, describeChange, mondayOf, shiftWeek, weekdayName, weekLabel,
  weeklyCsvReport, type BoardWorkday, type WeeklyClose,
} from '../../utils/weeklyClose';
import { listWorkdayCash } from '../../services/workdayImport.service';
import type { WorkdayCashRow } from '../../utils/workdayCash';
import { WorkdayCashCard } from './WorkdayCashCard';
import './WeeklyClose.css';

interface ViewProps {
  close: WeeklyClose;
  scopeName: string;
  /** Caja de la semana (ya filtrada al alcance). `undefined`: aún no se leyó o no se pidió. */
  cash?: WorkdayCashRow[];
}

/** Tabla del cierre: sin datos propios, para poder probarla sin la base. */
export function WeeklyCloseView({ close, scopeName, cash }: ViewProps) {
  const { current, comparison } = close;
  const t = current.totals;
  const trend = comparison.difference > 0 ? 'up' : comparison.difference < 0 ? 'down' : 'flat';
  return (
    <div className="weekly-body">
      {close.notices.length > 0 && (
        <ul className="weekly-notices" role="status" aria-label="Avisos del cierre">
          {close.notices.map(notice => <li key={notice}>{notice}</li>)}
        </ul>
      )}
      {close.empty ? (
        <div className="weekly-empty">
          <strong>Sin jornadas esta semana</strong>
          <span>{scopeName} no tiene jornadas importadas del {weekLabel(current.start)}. Si ya las enviaron, revisa «Recepción de jornadas».</span>
        </div>
      ) : (
        <>
          <div className="weekly-table-wrap">
            <table className="weekly-table">
              <caption className="weekly-sr">Cierre semanal de {scopeName}, semana del {weekLabel(current.start)}</caption>
              <thead>
                <tr>
                  <th scope="col">Día</th>
                  <th scope="col">Ventas</th>
                  <th scope="col">Total</th>
                  <th scope="col">Cobrado</th>
                  <th scope="col">Fiado</th>
                  <th scope="col">Visitas</th>
                  <th scope="col">Tiendas visitadas</th>
                  <th scope="col">Con compra</th>
                  <th scope="col">Ausencias</th>
                  <th scope="col">Pendientes</th>
                  <th scope="col" title="Jornadas que ya debían haber llegado y todavía no se importan">Sin importar</th>
                  <th scope="col">Estado</th>
                </tr>
              </thead>
              <tbody>
                {current.days.map(day => (
                  <tr key={day.date} className={day.missing.length > 0 || day.pending > 0 ? 'weekly-row--warn' : day.isFuture ? 'weekly-row--future' : undefined}>
                    <th scope="row">{weekdayName(day.date)} <small>{day.date.slice(8, 10)}/{day.date.slice(5, 7)}</small></th>
                    <td>{day.salesCount}</td>
                    <td>{formatMoney(day.total)}</td>
                    <td>{formatMoney(day.total - day.credit)}</td>
                    <td>{formatMoney(day.credit)}</td>
                    <td>{day.visits}</td>
                    <td>{day.storesVisited}</td>
                    <td>{day.storesBought}</td>
                    <td>{day.absences}</td>
                    <td>{day.pending}</td>
                    <td title={day.missing.join(', ')}>{day.missing.length}</td>
                    <td>{dayStateLabel(day)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="weekly-total">
                  <th scope="row">Total semana</th>
                  <td>{t.salesCount}</td>
                  <td>{formatMoney(t.total)}</td>
                  <td>{formatMoney(t.total - t.credit)}</td>
                  <td>{formatMoney(t.credit)}</td>
                  <td>{t.visits}</td>
                  <td>{t.storesVisited}</td>
                  <td>{t.storesBought}</td>
                  <td>{t.absences}</td>
                  <td>{t.pending}</td>
                  <td>{t.missing}</td>
                  <td>{close.notices.length > 0 ? 'Parcial' : 'Final'}</td>
                </tr>
                <tr>
                  <th scope="row">Semana anterior</th>
                  <td>{comparison.previous.totals.salesCount}</td>
                  <td>{formatMoney(comparison.previous.totals.total)}</td>
                  <td>{formatMoney(comparison.previous.totals.total - comparison.previous.totals.credit)}</td>
                  <td>{formatMoney(comparison.previous.totals.credit)}</td>
                  <td>{comparison.previous.totals.visits}</td>
                  <td>{comparison.previous.totals.storesVisited}</td>
                  <td>{comparison.previous.totals.storesBought}</td>
                  <td>{comparison.previous.totals.absences}</td>
                  <td>{comparison.previous.totals.pending}</td>
                  <td>{comparison.previous.totals.missing}</td>
                  <td />
                </tr>
              </tfoot>
            </table>
          </div>
          <p className="weekly-legend"><b>Pendientes</b>: jornadas recibidas con ventas por resolver. <b>Sin importar</b>: jornadas que ya debían haber llegado y todavía no se importan (las fechas se ven al pasar el cursor).</p>
          <p className={`weekly-change weekly-change--${trend}`}>
            Frente a la semana anterior: <b>{formatMoney(comparison.difference)}</b> ({describeChange(comparison)}).
          </p>
          {t.abonos > 0 && (
            <p className="weekly-change">
              Abonos de fiado en efectivo: <b>{formatMoney(t.abonos)}</b>. Debes recibir {formatMoney(t.total - t.credit + t.abonos)} (cobrado más abonos).
            </p>
          )}
          {current.workers.length > 1 && (
            <section className="weekly-workers" aria-label="Por vendedor">
              <h3>Por vendedor</h3>
              <ul>
                {current.workers.map(item => (
                  <li key={item.worker.id}>
                    <span>{item.worker.name}</span>
                    <b>{formatMoney(item.total)}</b>
                    <small>{item.salesCount} ventas · cobrado {formatMoney(item.total - item.credit)} · fiado {formatMoney(item.credit)}{item.abonos > 0 && ` · abonos en efectivo ${formatMoney(item.abonos)}`} · {item.visits} visitas · {item.workdays} jornadas</small>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {cash && <WorkdayCashCard title="Caja de la semana" rows={cash} perWorker />}
          {current.storesWithoutVisit.length > 0 && (
            <p className="weekly-unvisited">
              <b>{current.storesWithoutVisit.length} {current.storesWithoutVisit.length === 1 ? 'tienda asignada sin visita' : 'tiendas asignadas sin visita'}</b> esta semana:{' '}
              {current.storesWithoutVisit.slice(0, 12).join(', ')}{current.storesWithoutVisit.length > 12 ? '…' : ''}
            </p>
          )}
        </>
      )}
    </div>
  );
}

interface Props {
  workers: WorkerProfile[];
  stores: RouteStore[];
  /** Cambia cuando llegan jornadas nuevas, para releer la semana. */
  refreshKey: unknown;
}

export function WeeklyCloseTab({ workers, stores, refreshKey }: Props) {
  const { settings } = useSettings();
  const [today, setToday] = useState(() => bogotaToday());
  const [weekStart, setWeekStart] = useState(() => mondayOf(bogotaToday()));
  const [workerId, setWorkerId] = useState<string | null>(null);
  const [board, setBoard] = useState<{ workdays: BoardWorkday[]; absences: string[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    setError(null);
    loadWeekBoard(weekStart).then(
      loaded => { if (current) { setBoard(loaded); setToday(loaded.today); } },
      cause => { if (current) setError(`No se pudo leer la semana: ${errorMessage(cause)}`); },
    );
    return () => { current = false; };
  }, [weekStart, refreshKey]);

  // Caja de la semana: si falla, el cierre sigue y se avisa; nunca se inventa «todo cuadra».
  const [cashWeek, setCashWeek] = useState<{ weekStart: string; rows: WorkdayCashRow[] } | null>(null);
  const [cashError, setCashError] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    setCashError(null);
    listWorkdayCash(weekStart, shiftWeek(weekStart, 1)).then(
      rows => { if (current) setCashWeek({ weekStart, rows: rows.filter(row => row.workday < shiftWeek(weekStart, 1)) }); },
      cause => { if (current) setCashError(`No se pudo leer la caja de la semana: ${errorMessage(cause)}`); },
    );
    return () => { current = false; };
  }, [weekStart, refreshKey]);

  const worker = workers.find(item => item.id === workerId) ?? null;
  const scope = useMemo(() => worker ? [worker] : workers, [worker, workers]);
  const scopeName = worker?.name ?? 'Todo el equipo';
  const cash = useMemo(
    // Si nunca llegó ningún cuadre (el celular de hoy no lo pide) la tarjeta no aparece.
    () => cashWeek?.weekStart === weekStart && cashWeek.rows.length > 0
      ? cashWeek.rows.filter(row => scope.some(person => person.id === row.worker_id)) : undefined,
    [cashWeek, weekStart, scope],
  );
  const close = useMemo(() => board
    ? buildWeeklyClose({ workers: scope, workdays: board.workdays, absences: board.absences, today, weekStart, stores })
    : null, [board, scope, today, weekStart, stores]);
  const thisWeek = mondayOf(today);

  const exportFile = async (kind: 'pdf' | 'csv') => {
    if (!close) throw new Error('No hay cierre para exportar');
    {
      if (kind === 'csv') {
        const report = weeklyCsvReport(close, scopeName, settings.currency_decimals);
        const path = await save({ defaultPath: report.filename, filters: [{ name: 'CSV', extensions: ['csv'] }] });
        if (!path) return { message: 'Guardado cancelado', silent: true };
        await saveReportCsv(path, toCsv(report.headers, report.rows));
      } else {
        const { createWeeklyClosePdf } = await import('../../utils/weeklyClosePdf');
        const bytes = new Uint8Array(createWeeklyClosePdf(close, scopeName, settings.business_name).output('arraybuffer'));
        const path = await save({ defaultPath: `cierre-semanal-${weekStart}.pdf`, filters: [{ name: 'PDF', extensions: ['pdf'] }] });
        if (!path) return { message: 'Guardado cancelado', silent: true };
        await savePurchasePdf(/\.pdf$/i.test(path) ? path : `${path}.pdf`, Array.from(bytes));
      }
      return `${kind.toUpperCase()} guardado`;
    }
  };

  return (
    <section className="weekly" aria-label="Cierre semanal por vendedor">
      <div className="weekly-controls">
        <div className="weekly-week" role="group" aria-label="Semana">
          <button type="button" className="workers-button" onClick={() => setWeekStart(shiftWeek(weekStart, -1))}>← Anterior</button>
          <strong>{weekLabel(weekStart)}{weekStart === thisWeek ? ' (esta semana)' : ''}</strong>
          <button type="button" className="workers-button" disabled={weekStart >= thisWeek} onClick={() => setWeekStart(shiftWeek(weekStart, 1))}>Siguiente →</button>
          {weekStart !== thisWeek && (
            <button type="button" className="workers-link-button" onClick={() => setWeekStart(thisWeek)}>Ir a esta semana</button>
          )}
        </div>
        <label className="weekly-pick">
          <span>Vendedor</span>
          <select value={workerId ?? ''} onChange={event => setWorkerId(event.target.value || null)}>
            <option value="">Todo el equipo</option>
            {workers.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
        <div className="weekly-export">
          <ActionButton className="workers-button" disabled={!close || close.empty} action={() => exportFile('pdf')} pendingLabel="Generando…" errorPrefix="No se pudo guardar el PDF">Descargar PDF</ActionButton>
          <ActionButton className="workers-button" disabled={!close || close.empty} action={() => exportFile('csv')} pendingLabel="Guardando…" errorPrefix="No se pudo guardar el CSV">Exportar CSV</ActionButton>
        </div>
      </div>
      {error && <p className="workers-form-error" role="alert">{error}</p>}
      {!close && !error && <p className="weekly-loading" role="status">Leyendo la semana…</p>}
      {cashError && <p className="workers-form-error" role="alert">{cashError}</p>}
      {close && <WeeklyCloseView close={close} scopeName={scopeName} cash={cash} />}
    </section>
  );
}
