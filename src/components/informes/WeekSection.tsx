import { useEffect, useState } from 'react';
import { EmptyState } from '../ui/EmptyState';
import { Skeleton } from '../ui/Skeleton';
import { errorMessage } from '../../utils/audit';
import { formatMoney } from '../../utils/format';
import { colombiaDay } from '../../utils/liveDay';
import { isMobileApp } from '../../utils/mobileMode';
import { listReports, listReturnReports, salesByDayStore, ACTIVITY_EVENT } from '../../services/mobileApp.service';
import {
  addDays, compareWeeks, dayNumber, summarizeWeek, weekStart, weekTitle, weekdayLabel,
  type WeekSummary,
} from '../../utils/weekReport';

interface WeekData { current: WeekSummary; previous: WeekSummary; returns: number }

async function loadWeek(workerId: string, start: string): Promise<WeekData> {
  const previousStart = addDays(start, -7);
  const end = addDays(start, 6);
  const [sales, reports, returns] = await Promise.all([
    salesByDayStore(previousStart, end),
    listReports(workerId, previousStart),
    listReturnReports(workerId),
  ]);
  const marks = reports
    .filter(report => report.report_date >= previousStart && report.report_date <= end)
    .map(report => ({ day: report.report_date, storeId: report.store_id }));
  return {
    current: summarizeWeek(start, sales, marks),
    previous: summarizeWeek(previousStart, sales, marks),
    returns: returns.filter(report => report.reportDate >= start && report.reportDate <= end).length,
  };
}

export function WeekSection({ workerId }: { workerId: string }) {
  const today = colombiaDay(Date.now());
  const [start, setStart] = useState(() => weekStart(today));
  const [data, setData] = useState<WeekData | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isMobileApp()) return undefined;
    let cancelled = false;
    const run = () => {
      void loadWeek(workerId, start)
        .then(loaded => { if (!cancelled) { setData(loaded); setError(null); } })
        .catch(cause => { if (!cancelled) setError(errorMessage(cause)); });
    };
    setData(null);
    run();
    globalThis.addEventListener(ACTIVITY_EVENT, run);
    return () => { cancelled = true; globalThis.removeEventListener(ACTIVITY_EVENT, run); };
  }, [workerId, start]);

  if (!isMobileApp()) {
    return <EmptyState className="informes-empty" icon="📱" title="Disponible en la app del celular" hint="«Mi semana» usa las ventas guardadas en el celular." />;
  }

  const thisWeek = weekStart(today);
  const isCurrent = start === thisWeek;
  const canGoNext = start < thisWeek;
  const peak = data ? Math.max(1, ...data.current.days.map(day => day.total)) : 1;
  const comparison = data ? compareWeeks(data.current, data.previous) : null;
  const empty = data && data.current.sales === 0 && data.current.visits === 0;

  return (
    <div className="informes-stack informes-enter">
      <div className="informes-weeknav" role="group" aria-label="Elegir semana">
        <button type="button" aria-label="Semana anterior" onClick={() => setStart(addDays(start, -7))}>‹</button>
        <div>
          <strong>{weekTitle(start)}</strong>
          <small>{isCurrent ? 'Esta semana' : start === addDays(thisWeek, -7) ? 'Semana pasada' : 'Lunes a domingo'}</small>
        </div>
        <button type="button" aria-label="Semana siguiente" disabled={!canGoNext} onClick={() => setStart(addDays(start, 7))}>›</button>
      </div>
      {!isCurrent && <button type="button" className="informes-link" onClick={() => setStart(thisWeek)}>Volver a esta semana</button>}

      {error && <p className="informes-message informes-message--error" role="alert">{error}</p>}
      {!data && !error && <Skeleton rows={5} label="Cargando mi semana" className="informes-skeleton" />}

      {data && (
        <>
          <section className="informes-card informes-summary" aria-label="Resumen de la semana">
            <span className="informes-label">Vendido en la semana</span>
            <strong className="informes-total informes-num">{formatMoney(data.current.total)}</strong>
            <div className="informes-kpis">
              <div><b className="informes-num">{data.current.sales}</b><span>{data.current.sales === 1 ? 'venta' : 'ventas'}</span></div>
              <div><b className="informes-num">{data.current.visits}</b><span>{data.current.visits === 1 ? 'visita' : 'visitas'}</span></div>
              <div><b className="informes-num">{data.returns}</b><span>{data.returns === 1 ? 'devolución' : 'devoluciones'}</span></div>
            </div>
            {comparison && (
              <p className="informes-compare" role="status">
                {comparison.hasPrevious
                  ? `Semana anterior: ${formatMoney(data.previous.total)} · ${comparison.difference === 0 ? 'igual' : `${comparison.difference > 0 ? '+' : '−'}${formatMoney(Math.abs(comparison.difference))}`}${comparison.percent !== null && comparison.difference !== 0 ? ` (${comparison.percent > 0 ? '+' : '−'}${Math.abs(comparison.percent)} %)` : ''}`
                  : 'Sin ventas la semana anterior en este celular: no hay con qué comparar.'}
              </p>
            )}
          </section>

          {isCurrent && <p className="informes-note informes-note--info">Hoy sigue en curso: sus cifras pueden crecer.</p>}
          {data.current.unsent > 0 && (
            <p className="informes-note informes-note--warn" role="status">
              {data.current.unsent === 1 ? '1 venta' : `${data.current.unsent} ventas`} de esta semana aún no se {data.current.unsent === 1 ? 'ha' : 'han'} enviado a la oficina; ya {data.current.unsent === 1 ? 'está' : 'están'} en el total.
            </p>
          )}

          {empty ? (
            <EmptyState className="informes-empty" icon="📅" title="Sin ventas ni visitas en esta semana" hint="Cuando vendas o registres visitas, las verás aquí día por día." />
          ) : (
            <ul className="informes-days" aria-label="Detalle por día">
              {data.current.days.map(day => (
                <li key={day.day} className={`informes-day${day.day === today ? ' is-today' : ''}${day.day > today ? ' is-future' : ''}`}>
                  <span className="informes-day__name"><b>{weekdayLabel(day.day)}</b><small className="informes-num">{dayNumber(day.day)}</small></span>
                  <span className="informes-day__bar" aria-hidden="true"><i style={{ transform: `scaleX(${day.total / peak})` }} /></span>
                  <span className="informes-day__figures">
                    <b className="informes-num">{day.sales > 0 ? formatMoney(day.total) : '—'}</b>
                    <small className="informes-num">
                      {day.day > today ? 'Aún no llega' : `${day.sales} ${day.sales === 1 ? 'venta' : 'ventas'} · ${day.visits} ${day.visits === 1 ? 'visita' : 'visitas'}`}
                    </small>
                  </span>
                </li>
              ))}
            </ul>
          )}
          <p className="informes-hint">«Visitas» cuenta las tiendas con venta o con informe de visita ese día. El pago y los sueldos no se ven en el celular.</p>
        </>
      )}
    </div>
  );
}
