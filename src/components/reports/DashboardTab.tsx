import { lazy, memo, Suspense, useEffect, useMemo, useState } from 'react';
import type { ReportFilter } from '../../types/reports';
import type { AiSettings, CommercialContext } from '../../types/insights';
import { useSettings } from '../../context/AppContext';
import {
  getAiSettings,
  getCommercialContext,
} from '../../services/commercialCalendar.service';
import {
  getDashboardKpis,
  getSalesByPaymentMethod,
  getSalesHeatmap,
  getSalesSeries,
} from '../../services/reports.service';
import { formatMoney } from '../../utils/format';
import {
  getComparisonReportRange,
  todayInTimezone,
} from '../../utils/reportRanges';
import { formatBps } from '../../utils/reportFormat';
import { PaymentMethodChart } from './PaymentMethodChart';
import { SalesHeatmap } from './SalesHeatmap';
import { ReportCsvButton } from './ReportCsvButton';
import { buildSummaryCsv } from '../../utils/reportExport';
import { AiAdviceCard } from './AiAdviceCard';
import { Skeleton } from '../ui/Skeleton';
import { reportKey } from '../../services/reportCache';
import { useReportQuery, type ReportQuery } from '../../hooks/useReportQuery';
import { ReportLoading } from './ReportLoading';

const SalesChart = lazy(() =>
  import('./SalesChart').then(module => ({
    default: memo(module.SalesChart),
  })),
);
const PaymentMethodChartMemo = memo(PaymentMethodChart);
const SalesHeatmapMemo = memo(SalesHeatmap);

const TZ_ERROR = 'La zona horaria configurada no es válida. Corrígela en Ajustes';

/** Cuerpo de una tarjeta: «Cargando…» (con tiempo si tarda), error con reintento, o el contenido. */
function CardBody<T>({ query, children }: { query: ReportQuery<T>; children: (data: T) => React.ReactNode }) {
  if (query.error) {
    return (
      <div className="reports-error" role="alert">
        <span>{query.error}</span>
        <button type="button" onClick={query.reload}>Reintentar</button>
      </div>
    );
  }
  if (query.data === null) return <ReportLoading />;
  return <>{children(query.data)}</>;
}

interface DashboardTabProps {
  filter: ReportFilter;
}

const readableDate = (value: string) =>
  new Intl.DateTimeFormat('es-CO', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(`${value}T00:00:00Z`));

function signedUnits(value: number | null): string {
  if (value === null) return '—';
  const amount = new Intl.NumberFormat('es-CO', { signDisplay: 'always' }).format(value);
  return `${amount} uds.`;
}

function deltaTone(value: number | null): string {
  if (value === null || value === 0) return 'reports-delta--neutral';
  return value > 0 ? 'reports-delta--positive' : 'reports-delta--negative';
}

interface MetricCardProps {
  label: string;
  value: string;
  delta: string;
  tone: string;
  comparison: boolean;
}

function MetricCard({ label, value, delta, tone, comparison }: MetricCardProps) {
  const arrow = !comparison
    ? '↔'
    : tone.endsWith('neutral')
      ? '↔'
      : tone.endsWith('positive')
        ? '↑'
        : '↓';
  return (
    <article className="reports-kpi">
      <span className="reports-kpi-label">{label}</span>
      <strong className="reports-kpi-value">{value}</strong>
      <span className={`reports-delta ${tone}`}>
        <span aria-hidden="true">{arrow}</span>
        {comparison ? delta : 'Sin comparación'}
      </span>
    </article>
  );
}

function rangeFilter(range: { date_from: string; date_to: string }, filter: ReportFilter) {
  return {
    ...filter,
    date_from: range.date_from,
    date_to: range.date_to,
    compare_previous: false,
  };
}

export function DashboardTab({ filter }: DashboardTabProps) {
  const { settings } = useSettings();
  const today = todayInTimezone(settings.timezone);
  const [commercialContext, setCommercialContext] = useState<CommercialContext | null>(null);
  const [aiSettings, setAiSettings] = useState<AiSettings | null>(null);
  const [aiSettingsLoading, setAiSettingsLoading] = useState(true);
  const [aiSettingsError, setAiSettingsError] = useState(false);

  useEffect(() => {
    let active = true;
    getAiSettings()
      .then(value => {
        if (active) setAiSettings(value);
      })
      .catch(() => {
        if (active) setAiSettingsError(true);
      })
      .finally(() => {
        if (active) setAiSettingsLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    getCommercialContext()
      .then(context => {
        if (active) setCommercialContext(context);
      })
      .catch(() => {
        if (active) setCommercialContext(null);
      });

    return () => {
      active = false;
    };
  }, []);

  const previousFilter = useMemo(() => {
    if (!filter.compare_previous) return null;
    const previousRange = getComparisonReportRange({
      date_from: filter.date_from,
      date_to: filter.date_to,
    }, filter.compare_year_over_year ?? false);
    return previousRange ? rangeFilter(previousRange, filter) : null;
  }, [filter]);

  // Cada tarjeta pide solo lo suyo, en paralelo, y se pinta apenas llega. Solo los KPIs
  // dependen de las casillas de comparación; el resto depende únicamente del rango.
  const enabled = today !== null;
  const rangeKey = `${filter.date_from}|${filter.date_to}`;
  const kpisQuery = useReportQuery(
    enabled ? reportKey('dash-kpis', {
      from: filter.date_from,
      to: filter.date_to,
      prev: filter.compare_previous ?? false,
      yoy: filter.compare_year_over_year ?? false,
    }) : null,
    () => getDashboardKpis(filter),
    { keepPrevious: true },
  );
  const seriesQuery = useReportQuery(
    enabled ? reportKey('dash-series', { range: rangeKey }) : null,
    () => getSalesSeries(filter),
    { keepPrevious: true },
  );
  const previousSeriesQuery = useReportQuery(
    enabled && previousFilter
      ? reportKey('dash-series', { range: `${previousFilter.date_from}|${previousFilter.date_to}` })
      : null,
    () => (previousFilter ? getSalesSeries(previousFilter) : Promise.resolve([])),
    { keepPrevious: true },
  );
  const paymentsQuery = useReportQuery(
    enabled ? reportKey('dash-payments', { range: rangeKey }) : null,
    () => getSalesByPaymentMethod(filter),
    { keepPrevious: true },
  );
  const heatmapQuery = useReportQuery(
    enabled ? reportKey('dash-heatmap', { range: rangeKey }) : null,
    () => getSalesHeatmap(filter),
    { keepPrevious: true },
  );
  const data = kpisQuery.data ? { dashboard: kpisQuery.data } : null;
  const loading = kpisQuery.loading;
  const error = enabled ? kpisQuery.error : TZ_ERROR;
  const retry = kpisQuery.reload;
  const chartQuery: ReportQuery<{ series: NonNullable<typeof seriesQuery.data>; previous: NonNullable<typeof seriesQuery.data> }> = {
    data: seriesQuery.data && (!previousFilter || previousSeriesQuery.data)
      ? { series: seriesQuery.data, previous: previousFilter ? previousSeriesQuery.data ?? [] : [] }
      : null,
    loading: seriesQuery.loading || previousSeriesQuery.loading,
    error: seriesQuery.error ?? previousSeriesQuery.error,
    reload: () => { seriesQuery.reload(); if (previousFilter) previousSeriesQuery.reload(); },
  };

  const current = data?.dashboard.current;
  const previous = data?.dashboard.previous;
  const compared = Boolean(filter.compare_previous && previous);
  const rangeDays = Math.round(
    (Date.parse(`${filter.date_to}T00:00:00Z`) - Date.parse(`${filter.date_from}T00:00:00Z`))
      / 86_400_000,
  ) + 1;
  const marginChange = previous && current
    ? current.margin_bps - previous.margin_bps
    : null;
  const unitChange = previous && current ? current.units_sold - previous.units_sold : null;
  const money = (amount: number | undefined) =>
    formatMoney(amount ?? 0, settings.currency, settings.currency_decimals);

  const metricValues = [
    {
      label: 'Ventas',
      value: money(current?.gross_sales),
      delta: formatBps(data?.dashboard.gross_sales_delta.change_bps ?? null),
      amount: data?.dashboard.gross_sales_delta.change_bps ?? null,
    },
    {
      label: 'Utilidad',
      value: money(current?.gross_profit),
      delta: formatBps(data?.dashboard.gross_profit_delta.change_bps ?? null),
      amount: data?.dashboard.gross_profit_delta.change_bps ?? null,
    },
    {
      label: 'Margen',
      value: formatBps(current?.margin_bps ?? 0),
      delta: marginChange === null
        ? '—'
        : `${formatBps(marginChange).replace(' %', ' p.p.')}`,
      amount: marginChange,
    },
    {
      label: 'Tickets pagados',
      value: new Intl.NumberFormat('es-CO').format(current?.tickets ?? 0),
      delta: formatBps(data?.dashboard.tickets_delta.change_bps ?? null),
      amount: data?.dashboard.tickets_delta.change_bps ?? null,
    },
    {
      label: 'Ticket promedio',
      value: money(current?.avg_ticket),
      delta: formatBps(data?.dashboard.avg_ticket_delta.change_bps ?? null),
      amount: data?.dashboard.avg_ticket_delta.change_bps ?? null,
    },
    {
      label: 'Unidades',
      value: new Intl.NumberFormat('es-CO').format(current?.units_sold ?? 0),
      delta: signedUnits(unitChange),
      amount: unitChange,
    },
  ];

  return (
    <>
      <ReportCsvButton
        disabled={loading || !data || !current}
        buildReport={() => data
          ? buildSummaryCsv(
              { dashboard: data.dashboard },
              {
                date_from: filter.date_from,
                date_to: filter.date_to,
                timezone: settings.timezone,
                generatedAt: new Date(),
              },
              settings.currency_decimals,
              filter.compare_previous ?? false,
            )
          : null}
      />
      {error && (
        <div className="reports-error" role="alert">
          <span>{error}</span>
          <button type="button" onClick={retry}>
            Reintentar
          </button>
        </div>
      )}

      {enabled && (
        <div
          className={loading ? 'reports-content reports-content--refreshing' : 'reports-content'}
          aria-busy={loading}
        >
          {!current && !kpisQuery.error && (
            <div className="reports-skeleton" role="status" aria-label="Cargando reportes">
              <i /><i /><i /><i /><i /><i />
            </div>
          )}
          {data && filter.compare_previous && !data.dashboard.previous && (
            <p className="reports-warning" role="status">
              No se pudo calcular la comparación porque su rango queda fuera del límite de 732 días.
            </p>
          )}
          {current && (
          <p className="reports-note">Ventas y Utilidad no restan las devoluciones: míralas en Devoluciones.</p>
          )}
          {current && (
          <section className="reports-kpis" aria-label="Indicadores de ventas">
            {metricValues.map(metric => {
              const tone = deltaTone(metric.amount);
              return (
                <MetricCard
                  key={metric.label}
                  label={metric.label}
                  value={metric.value}
                  delta={metric.delta}
                  tone={tone}
                  comparison={compared}
                />
              );
            })}
          </section>
          )}

          {current && (current.items_without_cost > 0 || current.uncosted_tickets > 0) && (
            <aside className="reports-warning" role="status">
              <strong>
                {current.uncosted_tickets} tickets sin costo no entran en la utilidad
              </strong>
              <span>{current.items_without_cost} ítems vendidos sin costo registrado.</span>
            </aside>
          )}

          {current && current.tickets === 0 && current.courtesy_count === 0 && (
            <div className="reports-empty-state">No hay ventas en el período seleccionado.</div>
          )}

          <section className="reports-panel">
            <div className="reports-panel-heading">
              <div>
                <h2>Ventas y utilidad</h2>
                <p>
                  {readableDate(filter.date_from)} a {readableDate(filter.date_to)}
                  {rangeDays > 92 ? ' · por mes' : ' · por día'}
                </p>
              </div>
            </div>
            <CardBody query={chartQuery}>
              {({ series, previous: previousSeries }) => (
                <Suspense fallback={<Skeleton label="Cargando gráfica" variant="blocks" rows={1} />}>
                  <SalesChart
                    data={series}
                    previousData={previousSeries}
                    comparePrevious={filter.compare_previous ?? false}
                    monthly={rangeDays > 92}
                    currency={settings.currency}
                    decimals={settings.currency_decimals}
                  />
                </Suspense>
              )}
            </CardBody>
          </section>

          <div className="reports-chart-grid">
            <section className="reports-panel">
              <div className="reports-panel-heading">
                <div>
                  <h2>Ventas por método de pago</h2>
                  <p>Participación sobre el total vendido</p>
                </div>
              </div>
              <CardBody query={paymentsQuery}>
                {paymentMethods => (
                  <PaymentMethodChartMemo
                    data={paymentMethods}
                    currency={settings.currency}
                    decimals={settings.currency_decimals}
                  />
                )}
              </CardBody>
            </section>
            <section className="reports-panel">
              <div className="reports-panel-heading">
                <div>
                  <h2>Actividad por día y hora</h2>
                  <p>De lunes a domingo, hora local del negocio</p>
                </div>
              </div>
              <CardBody query={heatmapQuery}>
                {cells => (
                  <SalesHeatmapMemo
                    cells={cells}
                    currency={settings.currency}
                    decimals={settings.currency_decimals}
                  />
                )}
              </CardBody>
            </section>
          </div>

          {current && (
          <section className="reports-summary" aria-label="Cortesías y estados">
            <div>
              <span>Costo de ventas</span>
              <strong>{money(current.cogs)}</strong>
            </div>
            <div>
              <span>Cortesías</span>
              <strong>{current.courtesy_count}</strong>
            </div>
            <div>
              <span>Valor regalado</span>
              <strong>{money(current.courtesy_value)}</strong>
            </div>
            <div>
              <span>Costo de cortesías</span>
              <strong>{money(current.courtesy_cost)}</strong>
            </div>
            <div>
              <span>Anuladas</span>
              <strong>{current.cancelled_count}</strong>
            </div>
            <div>
              <span>Reembolsadas</span>
              <strong>{current.refunded_count}</strong>
            </div>
          </section>
          )}

          <AiAdviceCard
            ctx={commercialContext}
            aiSettings={aiSettings}
            aiSettingsLoading={aiSettingsLoading}
            aiSettingsError={aiSettingsError}
          />
        </div>
      )}
    </>
  );
}
