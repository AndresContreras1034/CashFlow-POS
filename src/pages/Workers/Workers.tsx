import { useState } from 'react';
import { formatMoney } from '../../utils/format';
import {
  getMockWorkersForMonth,
  MOCK_WORKER_ACTIVITY,
  MOCK_WORKER_MONTHS,
} from '../../utils/mockWorkforce';
import './Workers.css';

export default function Workers() {
  const [monthId, setMonthId] = useState<string>(MOCK_WORKER_MONTHS[MOCK_WORKER_MONTHS.length - 1].id);
  const [selectedWorkerId, setSelectedWorkerId] = useState<string | null>(null);
  const month = MOCK_WORKER_MONTHS.find(item => item.id === monthId)
    ?? MOCK_WORKER_MONTHS[MOCK_WORKER_MONTHS.length - 1];
  const workers = getMockWorkersForMonth(monthId);
  const selectedWorker = workers.find(worker => worker.id === selectedWorkerId) ?? null;
  const workerHistory = selectedWorker
    ? MOCK_WORKER_MONTHS.map(item => ({
        month: item,
        worker: getMockWorkersForMonth(item.id).find(worker => worker.id === selectedWorker.id)!,
      }))
    : [];
  const totalRevenue = workers.reduce((total, worker) => total + worker.revenue, 0);
  const totalSales = workers.reduce((total, worker) => total + worker.sales, 0);
  const averageTarget = Math.round(
    workers.reduce((total, worker) => total + worker.target, 0) / workers.length,
  );

  return (
    <div className="workers-page">
      <header className="workers-header">
        <div>
          <h1>Trabajadores</h1>
          <p>Equipo, turnos y trazabilidad mensual</p>
        </div>
        <label className="workers-month-select">
          <span>Mes de consulta</span>
          <select value={monthId} onChange={event => setMonthId(event.target.value)}>
            {MOCK_WORKER_MONTHS.map(item => (
              <option key={item.id} value={item.id}>{item.label}</option>
            ))}
          </select>
        </label>
      </header>

      <div className="workers-reference-note">
        <span aria-hidden="true">✦</span>
        Escenario comercial de referencia · registros locales para revisar la experiencia.
      </div>

      <section className="workers-summary" aria-label="Resumen del equipo">
        <article className="workers-stat"><span>Equipo</span><strong>{workers.length}</strong><small>personas en el período</small></article>
        <article className="workers-stat"><span>En turno ahora</span><strong>{workers.filter(worker => worker.status === 'En turno').length}</strong><small>de {workers.length} personas</small></article>
        <article className="workers-stat"><span>Ventas del equipo</span><strong>{formatMoney(totalRevenue * 100)}</strong><small>{totalSales} ventas · {month.label}</small></article>
        <article className="workers-stat"><span>Meta promedio</span><strong>{averageTarget}%</strong><small>cumplimiento simulado</small></article>
      </section>

      <section className="workers-panel">
        <div className="workers-panel-heading">
          <div><h2>Equipo y rendimiento</h2><p>Selecciona un trabajador para ver su historial y actividad</p></div>
          <span className="workers-period">{month.label.toUpperCase()}</span>
        </div>
        <div className="workers-table-wrap">
          <table className="workers-table">
            <thead>
              <tr><th scope="col">Trabajador</th><th scope="col">Estado</th><th scope="col" className="workers-number">Ventas</th><th scope="col" className="workers-number">Total vendido</th><th scope="col">Meta mensual</th></tr>
            </thead>
            <tbody>
              {workers.map(worker => (
                <tr
                  key={worker.id}
                  className={selectedWorkerId === worker.id ? 'workers-row workers-row--selected' : 'workers-row'}
                >
                  <td>
                    <button
                      type="button"
                      className="workers-person-select"
                      aria-expanded={selectedWorkerId === worker.id}
                      aria-controls={selectedWorkerId === worker.id ? `worker-detail-${worker.id}` : undefined}
                      onClick={() => {
                        setSelectedWorkerId(current => current === worker.id ? null : worker.id);
                      }}
                    >
                      <span className="workers-avatar">{worker.initials}</span>
                      <span><strong>{worker.name}</strong><small>{worker.role}</small></span>
                    </button>
                  </td>
                  <td data-label="Estado"><span className={`workers-status workers-status--${worker.status === 'En turno' ? 'active' : 'away'}`}><i />{worker.status}</span></td>
                  <td data-label="Ventas" className="workers-number">{worker.sales}</td>
                  <td data-label="Total vendido" className="workers-number">{formatMoney(worker.revenue * 100)}</td>
                  <td data-label="Meta mensual">
                    <div className="workers-target"><div><span>Meta</span><strong>{worker.target}%</strong></div><span className="workers-target-track" role="progressbar" aria-label={`Meta mensual de ${worker.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={worker.target}><i style={{ width: `${worker.target}%` }} /></span></div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {selectedWorker && (
        <section
          id={`worker-detail-${selectedWorker.id}`}
          className="workers-panel workers-detail"
          aria-live="polite"
          aria-labelledby={`worker-detail-title-${selectedWorker.id}`}
        >
          <div className="workers-panel-heading">
            <div className="workers-detail-title">
              <span className="workers-avatar">{selectedWorker.initials}</span>
              <div><h2 id={`worker-detail-title-${selectedWorker.id}`}>{selectedWorker.name}</h2><p>{selectedWorker.role} · detalle de {month.label}</p></div>
            </div>
            <button type="button" className="workers-close" onClick={() => setSelectedWorkerId(null)}>
              Cerrar
            </button>
          </div>

          <div className="workers-detail-stats">
            <article><span>Ventas</span><strong>{selectedWorker.sales}</strong></article>
            <article><span>Total vendido</span><strong>{formatMoney(selectedWorker.revenue * 100)}</strong></article>
            <article><span>Meta alcanzada</span><strong>{selectedWorker.target}%</strong></article>
            <article><span>Satisfacción</span><strong>{selectedWorker.rating.toLocaleString('es-CO', { minimumFractionDigits: 1 })} / 5</strong></article>
          </div>

          <div className="workers-detail-grid">
            <div>
              <h3>Historial mensual</h3>
              <div className="workers-history">
                {workerHistory.map(({ month: historyMonth, worker }) => (
                  <div className="workers-history-row" key={historyMonth.id}>
                    <span>{historyMonth.label}</span>
                    <strong>{formatMoney(worker.revenue * 100)}</strong>
                    <span>{worker.sales} ventas</span>
                    <b>{worker.target}% meta</b>
                  </div>
                ))}
              </div>
            </div>
            <div>
              <h3>Actividad reciente</h3>
              <ol className="workers-activity">
                {MOCK_WORKER_ACTIVITY.map(activity => (
                  <li key={activity.time}>
                    <time>{activity.time}</time>
                    <span>{activity.description}</span>
                    <strong>{formatMoney(activity.amount * 100)}</strong>
                  </li>
                ))}
              </ol>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
