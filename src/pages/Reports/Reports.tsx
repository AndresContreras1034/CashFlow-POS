import { lazy, Suspense, useState } from 'react';
import type { ReportFilter } from '../../types/reports';
import { useSettings } from '../../context/AppContext';
import { formatMoney } from '../../utils/format';
import { WorkerPerformanceChart } from '../../components/reports/WorkerPerformanceChart';
import { getMockWorkersForMonth, MOCK_WORKER_MONTHS } from '../../utils/mockWorkforce';
import {
  getReportRange,
  todayInTimezone,
  validateReportRange,
  type ReportRangePreset,
} from '../../utils/reportRanges';
import './Reports.css';
import '../../components/reports/ReportsComponents.css';

const DashboardTab = lazy(() =>
  import('../../components/reports/DashboardTab').then(module => ({
    default: module.DashboardTab,
  })),
);
const ProductsTab = lazy(() =>
  import('../../components/reports/ProductsTab').then(module => ({
    default: module.ProductsTab,
  })),
);
const InventoryTab = lazy(() =>
  import('../../components/reports/InventoryTab').then(module => ({
    default: module.InventoryTab,
  })),
);
const PayablesTab = lazy(() =>
  import('../../components/reports/PayablesTab').then(module => ({
    default: module.PayablesTab,
  })),
);

const PRESETS: Array<{ id: ReportRangePreset; label: string }> = [
  { id: 'last_7_days', label: 'Últimos 7 días' },
  { id: 'last_30_days', label: 'Últimos 30 días' },
  { id: 'last_90_days', label: 'Últimos 90 días' },
  { id: 'last_12_months', label: 'Últimos 12 meses' },
  { id: 'year_to_date', label: 'Año actual' },
  { id: 'previous_year', label: 'Año anterior' },
];

export default function Reports() {
  const { settings } = useSettings();
  const today = todayInTimezone(settings.timezone);
  const [preset, setPreset] = useState<ReportRangePreset | 'custom'>('last_7_days');
  const [filter, setFilter] = useState<ReportFilter>(() => ({
    ...(today
      ? getReportRange('last_7_days', today)
      : { date_from: '', date_to: '' }),
    granularity: 'day',
    compare_previous: true,
    compare_year_over_year: false,
  }));
  const [activeTab, setActiveTab] = useState<'summary' | 'products' | 'inventory' | 'payables' | 'workers'>('summary');
  const [categoryId, setCategoryId] = useState<number | null>(null);
  const [rankBy, setRankBy] = useState<'units' | 'revenue' | 'profit'>('revenue');
  const [productLimit, setProductLimit] = useState(10);
  const [inventoryCategoryId, setInventoryCategoryId] = useState<number | null>(null);
  const [alertLimit, setAlertLimit] = useState(25);
  const [creditorLimit, setCreditorLimit] = useState(10);
  const [dueLimit, setDueLimit] = useState(25);
  const [workerMonthId, setWorkerMonthId] = useState<string>(MOCK_WORKER_MONTHS[MOCK_WORKER_MONTHS.length - 1].id);
  const workerMonth = MOCK_WORKER_MONTHS.find(item => item.id === workerMonthId)
    ?? MOCK_WORKER_MONTHS[MOCK_WORKER_MONTHS.length - 1];
  const workerResults = getMockWorkersForMonth(workerMonthId);
  const workerSales = workerResults.reduce((total, worker) => total + worker.sales, 0);
  const workerRevenue = workerResults.reduce((total, worker) => total + worker.revenue, 0);
  const workerTarget = Math.round(
    workerResults.reduce((total, worker) => total + worker.target, 0) / workerResults.length,
  );
  const workerRating = (
    workerResults.reduce((total, worker) => total + worker.rating, 0) / workerResults.length
  ).toLocaleString('es-CO', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const topWorker = workerResults.reduce((best, worker) => worker.revenue > best.revenue ? worker : best);
  const opportunityWorker = workerResults.reduce((lowest, worker) => worker.target < lowest.target ? worker : lowest);
  const bestRating = Math.max(...workerResults.map(worker => worker.rating));
  const bestRatedWorkers = workerResults
    .filter(worker => worker.rating === bestRating)
    .map(worker => worker.name)
    .join(' y ');
  const rangeError = today === null
    ? 'La zona horaria configurada no es válida. Corrígela en Ajustes'
    : validateReportRange(filter.date_from, filter.date_to);

  const applyPreset = (nextPreset: ReportRangePreset) => {
    if (!today) return;
    setPreset(nextPreset);
    setFilter(current => ({
      ...current,
      ...getReportRange(nextPreset, today),
      compare_previous: true,
      compare_year_over_year: ['last_12_months', 'year_to_date', 'previous_year']
        .includes(nextPreset),
    }));
  };

  const updateDate = (field: 'date_from' | 'date_to', value: string) => {
    setPreset('custom');
    setFilter(current => ({
      ...current,
      [field]: value,
      compare_previous: true,
      compare_year_over_year: false,
    }));
  };

  return (
    <div className="reports-page">
      <header className="reports-header">
        <div>
          <h1>Reportes</h1>
          <p>Ventas y comportamiento del negocio</p>
        </div>
      </header>

      <section className="reports-panel reports-filters" aria-label="Filtros de reportes">
        <div className="reports-presets" aria-label="Períodos rápidos">
          {PRESETS.map(item => (
            <button
              type="button"
              key={item.id}
              className={`reports-preset ${preset === item.id ? 'reports-preset--active' : ''}`}
              aria-pressed={preset === item.id}
              disabled={!today}
              onClick={() => applyPreset(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div className="reports-filter-controls">
          <label>
            <span>Desde</span>
            <input
              type="date"
              value={filter.date_from}
              disabled={!today}
              onChange={event => updateDate('date_from', event.target.value)}
            />
          </label>
          <label>
            <span>Hasta</span>
            <input
              type="date"
              value={filter.date_to}
              disabled={!today}
              onChange={event => updateDate('date_to', event.target.value)}
            />
          </label>
          <div className="reports-select-field">
            <span>Agrupación automática: hasta 92 días por día; rangos mayores por mes</span>
          </div>
          <label className="reports-compare">
            <input
              type="checkbox"
              checked={filter.compare_previous ?? false}
              disabled={!today}
              onChange={event =>
                setFilter(current => ({
                  ...current,
                  compare_previous: event.target.checked,
                }))
              }
            />
            <span>
              Comparar con {filter.compare_year_over_year ? 'el año anterior' : 'el período anterior'}
            </span>
          </label>
        </div>
      </section>

      <div className="reports-tabs" role="tablist" aria-label="Secciones de reportes">
        <button
          type="button"
          role="tab"
          id="reports-tab-summary"
          aria-selected={activeTab === 'summary'}
          aria-controls="reports-panel-summary"
          className={activeTab === 'summary' ? 'reports-tab--active' : ''}
          onClick={() => setActiveTab('summary')}
        >
          Resumen
        </button>
        <button
          type="button"
          role="tab"
          id="reports-tab-products"
          aria-selected={activeTab === 'products'}
          aria-controls="reports-panel-products"
          className={activeTab === 'products' ? 'reports-tab--active' : ''}
          onClick={() => setActiveTab('products')}
        >
          Productos
        </button>
        <button
          type="button"
          role="tab"
          id="reports-tab-inventory"
          aria-selected={activeTab === 'inventory'}
          aria-controls="reports-panel-inventory"
          className={activeTab === 'inventory' ? 'reports-tab--active' : ''}
          onClick={() => setActiveTab('inventory')}
        >
          Inventario
        </button>
        <button
          type="button"
          role="tab"
          id="reports-tab-payables"
          aria-selected={activeTab === 'payables'}
          aria-controls="reports-panel-payables"
          className={activeTab === 'payables' ? 'reports-tab--active' : ''}
          onClick={() => setActiveTab('payables')}
        >
          Obligaciones
        </button>
        <button
          type="button"
          role="tab"
          id="reports-tab-workers"
          aria-selected={activeTab === 'workers'}
          aria-controls="reports-panel-workers"
          className={activeTab === 'workers' ? 'reports-tab--active' : ''}
          onClick={() => setActiveTab('workers')}
        >
          Trabajadores
        </button>
      </div>

      {rangeError ? (
        <div className="reports-error" role="alert">{rangeError}</div>
      ) : activeTab === 'summary' ? (
        <div
          id="reports-panel-summary"
          role="tabpanel"
          aria-labelledby="reports-tab-summary"
          className="reports-tab-panel"
        >
          <Suspense fallback={<p className="reports-empty">Cargando resumen…</p>}>
            <DashboardTab filter={filter} />
          </Suspense>
        </div>
      ) : activeTab === 'products' ? (
        <div
          id="reports-panel-products"
          role="tabpanel"
          aria-labelledby="reports-tab-products"
          className="reports-tab-panel"
        >
          <Suspense fallback={<p className="reports-empty">Cargando productos…</p>}>
            <ProductsTab
              filter={filter}
              categoryId={categoryId}
              onCategoryIdChange={setCategoryId}
              rankBy={rankBy}
              onRankByChange={setRankBy}
              productLimit={productLimit}
              onProductLimitChange={setProductLimit}
            />
          </Suspense>
        </div>
      ) : activeTab === 'inventory' ? (
        <div
          id="reports-panel-inventory"
          role="tabpanel"
          aria-labelledby="reports-tab-inventory"
          className="reports-tab-panel"
        >
          <Suspense fallback={<p className="reports-empty">Cargando inventario…</p>}>
            <InventoryTab
              filter={filter}
              categoryId={inventoryCategoryId}
              onCategoryIdChange={setInventoryCategoryId}
              alertLimit={alertLimit}
              onAlertLimitChange={setAlertLimit}
            />
          </Suspense>
        </div>
      ) : activeTab === 'payables' ? (
        <div
          id="reports-panel-payables"
          role="tabpanel"
          aria-labelledby="reports-tab-payables"
          className="reports-tab-panel"
        >
          <Suspense fallback={<p className="reports-empty">Cargando obligaciones…</p>}>
            <PayablesTab
              filter={filter}
              creditorLimit={creditorLimit}
              onCreditorLimitChange={setCreditorLimit}
              dueLimit={dueLimit}
              onDueLimitChange={setDueLimit}
            />
          </Suspense>
        </div>
      ) : (
        <div
          id="reports-panel-workers"
          role="tabpanel"
          aria-labelledby="reports-tab-workers"
          className="reports-tab-panel"
        >
          <section className="reports-panel reports-worker-trend">
            <div className="reports-panel-heading">
              <div><h2>Evolución mensual por trabajador</h2><p>Ventas acumuladas · enero a diciembre de 2026</p></div>
              <span className="reports-worker-source">ESCENARIO DE REFERENCIA</span>
            </div>
            <WorkerPerformanceChart />
            <p className="reports-worker-chart-note">Diciembre refleja el acumulado parcial hasta el día 6.</p>
          </section>
          <section className="reports-worker-kpis" aria-label={`Indicadores de trabajadores para ${workerMonth.label}`}>
            <article><span>Ventas del equipo</span><strong>{formatMoney(workerRevenue * 100)}</strong><small>{workerSales} ventas · {workerMonth.label}</small></article>
            <article><span>Promedio por venta</span><strong>{formatMoney(Math.round(workerRevenue * 100 / Math.max(workerSales, 1)))}</strong><small>Ticket medio del equipo</small></article>
            <article><span>Meta promedio</span><strong>{workerTarget}%</strong><small>avance del objetivo mensual</small></article>
            <article><span>Calificación promedio</span><strong>{workerRating} / 5</strong><small>satisfacción registrada</small></article>
          </section>
          <section className="reports-panel reports-worker-ranking">
            <div className="reports-panel-heading">
              <div>
                <h2>Rendimiento por trabajador</h2>
                <p>{workerMonth.label} · detalle de ventas, meta y satisfacción</p>
              </div>
              <label className="reports-worker-month-select">
                <span>Mes del detalle</span>
                <select value={workerMonthId} onChange={event => setWorkerMonthId(event.target.value)}>
                  {MOCK_WORKER_MONTHS.map(month => (
                    <option key={month.id} value={month.id}>{month.label}</option>
                  ))}
                </select>
              </label>
            </div>
            <div className="reports-worker-list">
              {workerResults.map(worker => (
                <article className="reports-worker-row" key={worker.initials}>
                  <span className="reports-worker-avatar">{worker.initials}</span>
                  <div className="reports-worker-name"><strong>{worker.name}</strong><small>{worker.role}</small></div>
                  <div className="reports-worker-bar">
                    <div><span>{worker.sales} ventas · {formatMoney(worker.revenue * 100)}</span><strong>{worker.target}% de meta</strong></div>
                    <span className="reports-worker-track"><i style={{ width: `${worker.target}%` }} /></span>
                  </div>
                  <div className="reports-worker-rating"><strong>{worker.rating.toLocaleString('es-CO', { minimumFractionDigits: 1 })}</strong><small>satisfacción</small></div>
                </article>
              ))}
            </div>
          </section>
          <section className="reports-panel">
            <div className="reports-panel-heading">
              <div><h2>Lectura de gestión</h2><p>Resumen del período seleccionado</p></div>
            </div>
            <div className="reports-worker-insights">
              <article><span>🏆</span><div><strong>Mayor venta acumulada</strong><p>{topWorker.name} · {formatMoney(topWorker.revenue * 100)} en {topWorker.sales} ventas</p></div></article>
              <article><span>💬</span><div><strong>Mejor satisfacción</strong><p>{bestRatedWorkers} · {bestRating.toLocaleString('es-CO', { minimumFractionDigits: 1 })} de 5</p></div></article>
              <article><span>📈</span><div><strong>Seguimiento sugerido</strong><p>{opportunityWorker.name} está en {opportunityWorker.target}% de su meta mensual.</p></div></article>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
