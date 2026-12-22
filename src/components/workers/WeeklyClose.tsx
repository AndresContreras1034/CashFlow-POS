import { useEffect, useMemo, useState } from 'react';
import { save } from '@tauri-apps/plugin-dialog';
import type { WorkerProfile } from '../../types/workforce';
import { useSettings } from '../../context/AppContext';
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
import './WeeklyClose.css';

interface ViewProps {
  close: WeeklyClose;
  scopeName: string;
}

/** Tabla del cierre: sin datos propios, para poder probarla sin la base. */
export function WeeklyCloseView({ close, scopeName }: ViewProps) {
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
                  <th scope="col">Visitas</th>
                  <th scope="col">Tiendas visitadas</th>
                  <th scope="col">Con compra</th>
                  <th scope="col">Ausencias</th>
                  <th scope="col">Pendientes</th>
                  <th scope="col">Sin importar</th>
                  <th scope="col">Estado</th>
                </tr>
              </thead>
              <tbody>
                {current.days.map(day => (
                  <tr key={day.date} className={day.missing.length > 0 || day.pending > 0 ? 'weekly-row--warn' : day.isFuture ? 'weekly-row--future' : undefined}>
                    <th scope="row">{weekdayName(day.date)} <small>{day.date.slice(8, 10)}/{day.date.slice(5, 7)}</small></th>
                    <td>{day.salesCount}</td>
                    <td>{formatMoney(day.total)}</td>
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
          <p className={`weekly-change weekly-change--${trend}`}>
            Frente a la semana anterior: <b>{formatMoney(comparison.difference)}</b> ({describeChange(comparison)}).
          </p>
          {current.workers.length > 1 && (
            <section className="weekly-workers" aria-label="Por vendedor">
              <h3>Por vendedor</h3>
              <ul>
                {current.workers.map(item => (
                  <li key={item.worker.id}>
                    <span>{item.worker.name}</span>
                    <b>{formatMoney(item.total)}</b>
                    <small>{item.salesCount} ventas · {item.visits} visitas · {item.workdays} jornadas</small>
                  </li>
                ))}
              </ul>
            </section>
          )}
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
  const [busy, setBusy] = useState<'pdf' | 'csv' | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    setError(null);
    loadWeekBoard(weekStart).then(
      loaded => { if (current) { setBoard(loaded); setToday(loaded.today); } },
      cause => { if (current) setError(`No se pudo leer la semana: ${errorMessage(cause)}`); },
    );
    return () => { current = false; };
  }, [weekStart, refreshKey]);

  const worker = workers.find(item => item.id === workerId) ?? null;
  const scope = useMemo(() => worker ? [worker] : workers, [worker, workers]);
  const scopeName = worker?.name ?? 'Todo el equipo';
  const close = useMemo(() => board
    ? buildWeeklyClose({ workers: scope, workdays: board.workdays, absences: board.absences, today, weekStart, stores })
    : null, [board, scope, today, weekStart, stores]);
  const thisWeek = mondayOf(today);

  const exportFile = async (kind: 'pdf' | 'csv') => {
    if (!close || busy) return;
    setBusy(kind);
    setExportError(null);
    try {
      if (kind === 'csv') {
        const report = weeklyCsvReport(close, scopeName, settings.currency_decimals);
        const path = await save({ defaultPath: report.filename, filters: [{ name: 'CSV', extensions: ['csv'] }] });
        if (path) await saveReportCsv(path, toCsv(report.headers, report.rows));
      } else {
        const { createWeeklyClosePdf } = await import('../../utils/weeklyClosePdf');
        const bytes = new Uint8Array(createWeeklyClosePdf(close, scopeName, settings.business_name).output('arraybuffer'));
        const path = await save({ defaultPath: `cierre-semanal-${weekStart}.pdf`, filters: [{ name: 'PDF', extensions: ['pdf'] }] });
        if (path) await savePurchasePdf(/\.pdf$/i.test(path) ? path : `${path}.pdf`, Array.from(bytes));
      }
    } catch (cause) {
      setExportError(`No se pudo guardar el ${kind.toUpperCase()}: ${errorMessage(cause)}`);
    } finally {
      setBusy(null);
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
          <button type="button" className="workers-button" disabled={!close || close.empty || busy !== null} onClick={() => void exportFile('pdf')}>
            {busy === 'pdf' ? 'Generando…' : 'Descargar PDF'}
          </button>
          <button type="button" className="workers-button" disabled={!close || close.empty || busy !== null} onClick={() => void exportFile('csv')}>
            {busy === 'csv' ? 'Guardando…' : 'Exportar CSV'}
          </button>
        </div>
      </div>
      {error && <p className="workers-form-error" role="alert">{error}</p>}
      {exportError && <p className="workers-form-error" role="alert">{exportError}</p>}
      {!close && !error && <p className="weekly-loading" role="status">Leyendo la semana…</p>}
      {close && <WeeklyCloseView close={close} scopeName={scopeName} />}
    </section>
  );
}
