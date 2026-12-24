import { lazy, memo, Suspense, useEffect, useState } from 'react';
import { useImportTick } from '../../hooks/useImportTick';
import type { ReportFilter } from '../../types/reports';
import { useSettings } from '../../context/AppContext';
import { WorkerSalesTab } from '../../components/reports/WorkerSalesTab';
import {
  getReportRange,
  todayInTimezone,
  validateReportRange,
  type ReportRangePreset,
} from '../../utils/reportRanges';
import './Reports.css';
import '../../components/reports/ReportsComponents.css';
import { Skeleton } from '../../components/ui/Skeleton';
import { ActionButton } from '../../components/ui/ActionButton';
import { invalidateReportCache } from '../../services/reportCache';

/** Rango a partir del cual avisamos que el cálculo puede tardar. */
const LONG_RANGE_DAYS = 365;
/** Espera tras el último cambio de fechas escritas a mano antes de pedir datos. */
const FILTER_DEBOUNCE_MS = 450;

const DashboardTab = lazy(() =>
  import('../../components/reports/DashboardTab').then(module => ({
    default: memo(module.DashboardTab),
  })),
);
const ProductsTab = lazy(() =>
  import('../../components/reports/ProductsTab').then(module => ({
    default: memo(module.ProductsTab),
  })),
);
const InventoryTab = lazy(() =>
  import('../../components/reports/InventoryTab').then(module => ({
    default: memo(module.InventoryTab),
  })),
);
const PayablesTab = lazy(() =>
  import('../../components/reports/PayablesTab').then(module => ({
    default: memo(module.PayablesTab),
  })),
);

const CollectionsView = lazy(() => import('./views/CollectionsView'));

const PRESETS: Array<{ id: ReportRangePreset; label: string }> = [
  { id: 'last_7_days', label: 'Últimos 7 días' },
  { id: 'last_30_days', label: 'Últimos 30 días' },
  { id: 'last_90_days', label: 'Últimos 90 días' },
  { id: 'last_12_months', label: 'Últimos 12 meses' },
  { id: 'year_to_date', label: 'Año actual' },
  { id: 'previous_year', label: 'Año anterior' },
];

const TAB_PRELOAD: Record<string, () => Promise<unknown>> = {
  summary: () => import('../../components/reports/DashboardTab'),
  products: () => import('../../components/reports/ProductsTab'),
  inventory: () => import('../../components/reports/InventoryTab'),
  payables: () => import('../../components/reports/PayablesTab'),
};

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
  // Lo que ven las pestañas: los presets aplican al instante; las fechas escritas esperan a que
  // se deje de teclear (si no, cada dígito del año lanzaría todas las consultas).
  const [appliedFilter, setAppliedFilter] = useState(filter);
  useEffect(() => {
    if (preset !== 'custom') {
      setAppliedFilter(filter);
      return undefined;
    }
    const timer = setTimeout(() => setAppliedFilter(filter), FILTER_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [filter, preset]);
  const importTick = useImportTick();
  const [refreshTick, setRefreshTick] = useState(0);
  const dataKey = `${importTick}-${refreshTick}`;
  const [activeTab, setActiveTab] = useState<'summary' | 'products' | 'inventory' | 'payables' | 'workers' | 'collections'>('summary');
  const [categoryId, setCategoryId] = useState<number | null>(null);
  const [rankBy, setRankBy] = useState<'units' | 'revenue' | 'profit'>('revenue');
  const [productLimit, setProductLimit] = useState(10);
  const [inventoryCategoryId, setInventoryCategoryId] = useState<number | null>(null);
  const [alertLimit, setAlertLimit] = useState(25);
  const [creditorLimit, setCreditorLimit] = useState(10);
  const [dueLimit, setDueLimit] = useState(25);
  const rangeError = today === null
    ? 'La zona horaria configurada no es válida. Corrígela en Ajustes'
    : validateReportRange(filter.date_from, filter.date_to);

  const preloadTab = (id: string) => { void TAB_PRELOAD[id]?.(); };
  const rangeDays = rangeError
    ? 0
    : Math.round((Date.parse(`${filter.date_to}T00:00:00Z`) - Date.parse(`${filter.date_from}T00:00:00Z`)) / 86_400_000) + 1;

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
        <ActionButton
          className="btn btn-ghost"
          disabled={!today}
          pendingLabel="Actualizando…"
          action={() => {
            invalidateReportCache();
            setRefreshTick(value => value + 1);
            return 'Reportes actualizados';
          }}
        >
          Actualizar
        </ActionButton>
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

      {rangeDays > LONG_RANGE_DAYS && (
        <p className="reports-warning" role="status">
          Este rango es largo ({rangeDays} días) y puede tardar un poco. Las ventas se muestran agrupadas
          por mes; para verlo más rápido elige un período más corto
          {filter.compare_previous ? ' o quita la comparación' : ''}.
          {filter.compare_previous && (
            <ActionButton
              className="btn btn-ghost"
              action={() => {
                setFilter(current => ({ ...current, compare_previous: false }));
                return 'Comparación quitada';
              }}
            >
              Quitar comparación
            </ActionButton>
          )}
        </p>
      )}

      <div className="reports-tabs" role="tablist" aria-label="Secciones de reportes">
        <button
          type="button"
          role="tab"
          id="reports-tab-summary"
          aria-selected={activeTab === 'summary'}
          aria-controls="reports-panel-summary"
          className={activeTab === 'summary' ? 'reports-tab--active' : ''}
          onPointerEnter={() => preloadTab('summary')}
          onFocus={() => preloadTab('summary')}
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
          onPointerEnter={() => preloadTab('products')}
          onFocus={() => preloadTab('products')}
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
          onPointerEnter={() => preloadTab('inventory')}
          onFocus={() => preloadTab('inventory')}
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
          onPointerEnter={() => preloadTab('payables')}
          onFocus={() => preloadTab('payables')}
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
        <button
          type="button"
          role="tab"
          id="reports-tab-collections"
          aria-selected={activeTab === 'collections'}
          aria-controls="reports-panel-collections"
          className={activeTab === 'collections' ? 'reports-tab--active' : ''}
          onClick={() => setActiveTab('collections')}
        >
          Decisiones del negocio
        </button>
      </div>

      {rangeError ? (
        <div className="reports-error" role="alert">{rangeError}</div>
      ) : activeTab === 'collections' ? (
        <div id="reports-panel-collections" role="tabpanel" aria-labelledby="reports-tab-collections" className="reports-tab-panel">
          <Suspense fallback={<Skeleton label="Cargando decisiones del negocio" variant="blocks" rows={3} />}>
            <CollectionsView filter={filter} />
          </Suspense>
        </div>
      ) : activeTab === 'summary' ? (
        <div
          id="reports-panel-summary"
          role="tabpanel"
          aria-labelledby="reports-tab-summary"
          className="reports-tab-panel"
        >
          <Suspense fallback={<Skeleton label="Cargando resumen" variant="blocks" rows={3} />}>
            <DashboardTab key={dataKey} filter={appliedFilter} />
          </Suspense>
        </div>
      ) : activeTab === 'products' ? (
        <div
          id="reports-panel-products"
          role="tabpanel"
          aria-labelledby="reports-tab-products"
          className="reports-tab-panel"
        >
          <Suspense fallback={<Skeleton label="Cargando productos" variant="blocks" rows={3} />}>
            <ProductsTab
              key={dataKey}
              filter={appliedFilter}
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
          <Suspense fallback={<Skeleton label="Cargando inventario" variant="blocks" rows={3} />}>
            <InventoryTab
              key={dataKey}
              filter={appliedFilter}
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
          <Suspense fallback={<Skeleton label="Cargando obligaciones" variant="blocks" rows={3} />}>
            <PayablesTab
              key={dataKey}
              filter={appliedFilter}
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
          <WorkerSalesTab key={dataKey} />
        </div>
      )}
    </div>
  );
}
