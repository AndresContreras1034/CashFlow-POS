import { useEffect, useMemo, useState } from 'react';
import { getWorkerSales, type WorkerSalesRow } from '../../services/fieldTeam.service';
import { errorMessage } from '../../utils/audit';
import { formatMoney } from '../../utils/format';
import { WorkerPerformanceChart } from './WorkerPerformanceChart';

const monthLabel = (month: string) => new Intl.DateTimeFormat('es-CO', { month: 'short', year: 'numeric', timeZone: 'UTC' })
  .format(new Date(`${month}-15T12:00:00Z`));

/** Ventas recibidas de cada vendedor de ruta, por mes. */
export function WorkerSalesTab() {
  const [rows, setRows] = useState<WorkerSalesRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    getWorkerSales(12)
      .then(result => { if (active) setRows(result); })
      .catch(cause => { if (active) setError(errorMessage(cause)); });
    return () => { active = false; };
  }, []);

  const months = useMemo(() => [...new Set((rows ?? []).map(row => row.month))].sort(), [rows]);
  const trend = useMemo(() => months.map(month => ({
    label: monthLabel(month),
    series: (rows ?? []).filter(row => row.month === month)
      .map(row => ({ id: row.worker_id, name: row.name, value: row.total })),
  })), [months, rows]);

  if (error) return <p className="reports-empty" role="alert">No se pudieron cargar las ventas por vendedor: {error}</p>;
  if (rows === null) return <p className="reports-empty">Cargando ventas por vendedor…</p>;
  if (rows.length === 0) return <p className="reports-empty">Todavía no hay jornadas recibidas.</p>;

  const month = selected && months.includes(selected) ? selected : months[months.length - 1];
  const results = rows.filter(row => row.month === month).sort((a, b) => b.total - a.total);
  const total = results.reduce((sum, row) => sum + row.total, 0);
  const count = results.reduce((sum, row) => sum + row.sales_count, 0);
  const best = Math.max(...results.map(row => row.total), 1);

  return (
    <>
      <section className="reports-panel reports-worker-trend">
        <div className="reports-panel-heading">
          <div><h2>Evolución mensual por trabajador</h2><p>Ventas recibidas en los últimos 12 meses</p></div>
        </div>
        <WorkerPerformanceChart data={trend} />
      </section>
      <section className="reports-worker-kpis" aria-label={`Indicadores de trabajadores para ${monthLabel(month)}`}>
        <article><span>Ventas del equipo</span><strong>{formatMoney(total)}</strong><small>{count} ventas · {monthLabel(month)}</small></article>
        <article><span>Promedio por venta</span><strong>{formatMoney(Math.round(total / Math.max(count, 1)))}</strong><small>Ticket medio del equipo</small></article>
      </section>
      <section className="reports-panel reports-worker-ranking">
        <div className="reports-panel-heading">
          <div><h2>Rendimiento por trabajador</h2><p>{monthLabel(month)}</p></div>
          <label className="reports-worker-month-select">
            <span>Mes del detalle</span>
            <select value={month} onChange={event => setSelected(event.target.value)}>
              {months.map(item => <option key={item} value={item}>{monthLabel(item)}</option>)}
            </select>
          </label>
        </div>
        <div className="reports-worker-list">
          {results.map(row => (
            <article className="reports-worker-row" key={row.worker_id}>
              <span className="reports-worker-avatar">{row.name.charAt(0).toLocaleUpperCase()}</span>
              <div className="reports-worker-name"><strong>{row.name}</strong><small>{row.sales_count} ventas</small></div>
              <div className="reports-worker-bar">
                <div><span>{formatMoney(row.total)}</span></div>
                <span className="reports-worker-track"><i style={{ width: `${(row.total / best) * 100}%` }} /></span>
              </div>
            </article>
          ))}
        </div>
      </section>
    </>
  );
}
