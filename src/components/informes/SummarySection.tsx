import { useEffect, useMemo, useState } from 'react';
import { EmptyState } from '../ui/EmptyState';
import { Skeleton } from '../ui/Skeleton';
import { errorMessage } from '../../utils/audit';
import { formatMoney } from '../../utils/format';
import { colombiaDay } from '../../utils/liveDay';
import { isMobileApp } from '../../utils/mobileMode';
import type { RouteStore } from '../../utils/routeStores';
import { ACTIVITY_EVENT, listReturnReports, listSalesInRange } from '../../services/mobileApp.service';
import { PERIODS, periodRange, summarizePeriod, type PeriodKey, type PeriodSummary } from '../../utils/periodReport';
import { Collapsible } from './Collapsible';

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const PERIOD_NOTE: Record<PeriodKey, string> = { hoy: 'hoy', semana: 'esta semana (lunes a hoy)', mes: 'este mes (día 1 a hoy)' };
// El período elegido se recuerda mientras dure la sesión.
let lastPeriod: PeriodKey = 'hoy';

/** Vista pura (sin base de datos): la usan la sección y las pruebas. */
export function SummaryView({ period, onPeriod, summary }: { period: PeriodKey; onPeriod: (key: PeriodKey) => void; summary: PeriodSummary | null }) {
  return (
    <div className="informes-stack informes-enter">
      <div className="informes-chips" role="group" aria-label="Período">
        {PERIODS.map(item => (
          <button key={item.key} type="button" className={`informes-chip${item.key === period ? ' is-active' : ''}`}
            aria-pressed={item.key === period} onClick={() => onPeriod(item.key)}>{item.label}</button>
        ))}
      </div>
      {summary && <Body period={period} summary={summary} />}
    </div>
  );
}

function Body({ period, summary }: { period: PeriodKey; summary: PeriodSummary }) {
  const empty = summary.sales === 0 && summary.returnReports === 0;
  if (empty) {
    return <EmptyState className="informes-empty" icon="📊" title={`Sin ventas ni devoluciones ${PERIOD_NOTE[period]}`} hint="Cuando vendas, fíes o registres una devolución, verás aquí las cifras." />;
  }
  const showMethods = summary.methods.length > 0;
  return (
    <>
      <section className="informes-card informes-figures" aria-label="Resumen del período">
        <div className="informes-figure informes-figure--main"><span>Ventas</span><b className="informes-num">{formatMoney(summary.total)}</b><small>{plural(summary.sales, 'venta', 'ventas')}</small></div>
        <div className="informes-figure"><span>Cobrado</span><b className="informes-num">{formatMoney(summary.collected)}</b></div>
        <div className="informes-figure"><span>Fiado</span><b className="informes-num">{formatMoney(summary.credit)}</b></div>
        <div className="informes-figure"><span>Devoluciones</span><b className="informes-num">{summary.returnUnits}</b><small>{plural(summary.returnReports, 'informe', 'informes')}</small></div>
      </section>

      <Collapsible id="productos" title="Por producto" summary={plural(summary.products.length, 'producto', 'productos')}>
        {summary.products.length === 0 ? <p className="informes-hint">Sin ventas en el período.</p> : (
          <ul className="informes-items">
            {summary.products.map(line => (
              <li key={line.name}><span className="informes-fold__name">{line.name} <small>× {line.quantity}</small></span><b className="informes-num">{formatMoney(line.total)}</b></li>
            ))}
          </ul>
        )}
      </Collapsible>
      <Collapsible id="tiendas" title="Por tienda" summary={plural(summary.stores.length, 'tienda', 'tiendas')}>
        {summary.stores.length === 0 ? <p className="informes-hint">Sin ventas en el período.</p> : (
          <ul className="informes-items">
            {summary.stores.map(line => (
              <li key={line.storeId ?? 'none'}>
                <span className="informes-fold__name">{line.name} <small>{plural(line.sales, 'venta', 'ventas')}{line.credit > 0 ? ` · fiado ${formatMoney(line.credit)}` : ''}</small></span>
                <b className="informes-num">{formatMoney(line.total)}</b>
              </li>
            ))}
          </ul>
        )}
      </Collapsible>
      <Collapsible id="devoluciones" title="Devoluciones" summary={plural(summary.returnUnits, 'unidad', 'unidades')}>
        {summary.returns.length === 0 ? <p className="informes-hint">Sin devoluciones en el período.</p> : (
          <ul className="informes-items">
            {summary.returns.map(line => (
              <li key={line.name}><span className="informes-fold__name">{line.name}</span><b className="informes-num">{line.quantity}</b></li>
            ))}
          </ul>
        )}
        <p className="informes-hint">Para registrar o corregir una devolución usa la pestaña «Devoluciones».</p>
      </Collapsible>
      <Collapsible id="fiados" title="Fiados" summary={formatMoney(summary.credit)}>
        {summary.credits.length === 0 ? <p className="informes-hint">Sin fiados en el período.</p> : (
          <ul className="informes-items">
            {summary.credits.map(line => (
              <li key={line.saleId}>
                <span className="informes-fold__name">{line.storeName} <small>venta #{line.saleId}{line.dueDate ? ` · vence ${line.dueDate}` : ''}</small></span>
                <b className="informes-num">{formatMoney(line.amount)}</b>
              </li>
            ))}
          </ul>
        )}
      </Collapsible>
      {showMethods && (
        <Collapsible id="cobros" title="Cómo se cobró" summary={summary.hasLegacyMethods ? 'con métodos' : undefined}>
          <ul className="informes-items">
            {summary.methods.map(line => (
              <li key={line.label}><span className="informes-fold__name">{line.label}</span><b className="informes-num">{formatMoney(line.amount)}</b></li>
            ))}
          </ul>
          {summary.hasLegacyMethods && <p className="informes-hint">Los métodos (efectivo, transferencia…) salen solo de ventas anteriores que los tenían; las nuevas dicen «Pagado».</p>}
        </Collapsible>
      )}
    </>
  );
}

export function SummarySection({ worker, stores }: { worker: { id: string }; stores: RouteStore[] }) {
  const [period, setPeriodState] = useState<PeriodKey>(lastPeriod);
  const [summary, setSummary] = useState<PeriodSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const names = useMemo(() => new Map(stores.map(store => [store.id, store.name])), [stores]);
  const setPeriod = (key: PeriodKey) => { lastPeriod = key; setPeriodState(key); };

  useEffect(() => {
    if (!isMobileApp()) return undefined;
    let cancelled = false;
    const range = periodRange(period, colombiaDay(Date.now()));
    const run = () => {
      void Promise.all([listSalesInRange(range.from, range.to), listReturnReports(worker.id)])
        .then(([sales, returns]) => { if (!cancelled) { setSummary(summarizePeriod(sales, returns, id => names.get(id), range)); setError(null); } })
        .catch(cause => { if (!cancelled) setError(errorMessage(cause)); });
    };
    setSummary(null);
    run();
    globalThis.addEventListener(ACTIVITY_EVENT, run);
    return () => { cancelled = true; globalThis.removeEventListener(ACTIVITY_EVENT, run); };
  }, [worker.id, period, names]);

  if (!isMobileApp()) {
    return <EmptyState className="informes-empty" icon="📱" title="Disponible en la app del celular" hint="El resumen usa las ventas guardadas en el celular." />;
  }
  return (
    <>
      <SummaryView period={period} onPeriod={setPeriod} summary={summary} />
      {error && <p className="informes-message informes-message--error" role="alert">{error}</p>}
      {!summary && !error && <Skeleton rows={4} label="Cargando el resumen" className="informes-skeleton" />}
    </>
  );
}
