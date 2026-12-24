import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ReportCsvButton } from '../../../components/reports/ReportCsvButton';
import { ActionButton } from '../../../components/ui/ActionButton';
import { useSettings } from '../../../context/AppContext';
import {
  getDormantCapital,
  getReceivablesAging,
  getSellerPerformance,
  type DormantCapital,
  type ReceivablesAging,
  type SellerPerformance,
} from '../../../services/receivables.service';
import { errorMessage } from '../../../utils/audit';
import {
  collectionMessage,
  dormantCsv,
  monthsOwedText,
  percentText,
  receivablesCsv,
  RISK_LABEL,
} from '../../../utils/collections';
import { formatAttributes, formatMoney } from '../../../utils/format';
import { formatQty } from '../../../utils/quantity';
import { sellerInsights, sellersCsv, WEEKDAYS, worstIndex } from '../../../utils/sellerPerformance';
import type { ReportFilter } from '../../../types/reports';

/** Pide sus datos al montarse; si tarda más de 2 s avisa que está calculando. */
function useReport<T>(load: () => Promise<T>, deps: readonly unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [slow, setSlow] = useState(false);
  const request = useRef(0);
  useEffect(() => {
    const id = ++request.current;
    setError(null);
    setSlow(false);
    const timer = window.setTimeout(() => setSlow(true), 2000);
    load()
      .then(result => { if (id === request.current) setData(result); })
      .catch(cause => { if (id === request.current) setError(errorMessage(cause)); })
      .finally(() => window.clearTimeout(timer));
    return () => { request.current += 1; window.clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return { data, error, slow };
}

const Waiting = ({ slow }: { slow: boolean }) => (
  <p role="status" aria-live="polite">{slow ? 'Calculando… la primera vez puede tardar unos segundos.' : 'Cargando…'}</p>
);

export function FiadosAging() {
  const { settings } = useSettings();
  const decimals = settings.currency_decimals;
  const [onlyOverdue, setOnlyOverdue] = useState(false);
  const { data, error, slow } = useReport<ReceivablesAging>(
    () => getReceivablesAging({ onlyOverdue }),
    [onlyOverdue],
  );
  const money = (value: number) => formatMoney(value, undefined, decimals);
  const copy = useCallback(async (message: string) => {
    await navigator.clipboard.writeText(message);
    return 'Mensaje copiado';
  }, []);

  return (
    <section className="reports-card" aria-labelledby="fiados-aging-title">
      <h2 id="fiados-aging-title">Fiados por cobrar</h2>
      <p>Al día de hoy: cuánto te deben, desde hace cuánto y a quién conviene cobrar primero.</p>
      <label>
        <input type="checkbox" checked={onlyOverdue} onChange={event => setOnlyOverdue(event.target.checked)} />
        {' '}Solo tiendas con fiados vencidos
      </label>
      {error && <div className="reports-error" role="alert">{error}</div>}
      {!data && !error && <Waiting slow={slow} />}
      {data && (
        <>
          <p>
            <strong>{`Te deben ${money(data.total_debt)}`}</strong>
            {` en ${data.total_fiados} ${data.total_fiados === 1 ? 'fiado' : 'fiados'}`}
            {data.overdue_count > 0 && ` · vencido: ${money(data.overdue_amount)} (${data.overdue_count})`}
            {data.red_stores > 0 && ` · ${data.red_stores} ${data.red_stores === 1 ? 'tienda en rojo' : 'tiendas en rojo'}`}
          </p>
          <ul className="reports-kpis">
            {data.buckets.map(bucket => (
              <li key={bucket.label}>
                <span>{bucket.label}</span>{' '}
                <strong>{money(bucket.amount)}</strong>{` · ${bucket.count}`}
              </li>
            ))}
          </ul>
          {data.stores.length === 0 ? (
            <p>No hay tiendas con fiados pendientes con este filtro.</p>
          ) : (
            <table className="reports-table">
              <thead>
                <tr><th>Tienda</th><th>Riesgo</th><th>Deben</th><th>Más de 30 días</th><th>Más vieja</th><th>Ya abonó</th><th>Qué hacer</th></tr>
              </thead>
              <tbody>
                {data.stores.map(store => (
                  <tr key={`${store.customer_id ?? store.store_name}`}>
                    <td>{store.store_name}{store.unlinked ? ' (sin vincular)' : ''}{store.worker_name ? ` · ${store.worker_name}` : ''}</td>
                    <td>{RISK_LABEL[store.risk]}: {store.reason}{store.months_owed_x100 !== null && ` (${monthsOwedText(store.months_owed_x100)})`}</td>
                    <td>{money(store.debt)}</td>
                    <td>{percentText(store.over_30_bps)}</td>
                    <td>{`${store.max_days} días`}</td>
                    <td>{percentText(store.paid_ratio_bps)}</td>
                    <td>
                      <ActionButton className="btn btn-ghost" action={() => copy(collectionMessage(store, decimals))} pendingLabel="Copiando…" errorPrefix="No se pudo copiar">
                        Copiar mensaje de cobro
                      </ActionButton>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {data.truncated && <p>Se muestran las 500 tiendas más urgentes.</p>}
          <p><Link to="/cuentas/cobrar">Ir a Fiados para registrar abonos</Link></p>
          <ReportCsvButton disabled={data.stores.length === 0} buildReport={() => (data.stores.length ? receivablesCsv(data.stores, data.today, decimals) : null)} />
        </>
      )}
    </section>
  );
}

export function DormantCapitalReport() {
  const { settings } = useSettings();
  const decimals = settings.currency_decimals;
  const { data, error, slow } = useReport<DormantCapital>(() => getDormantCapital(), []);
  const money = (value: number) => formatMoney(value, undefined, decimals);

  return (
    <section className="reports-card" aria-labelledby="dormant-title">
      <h2 id="dormant-title">Mercancía que no se mueve</h2>
      <p>Al día de hoy: plata guardada en productos que llevan semanas sin venderse.</p>
      {error && <div className="reports-error" role="alert">{error}</div>}
      {!data && !error && <Waiting slow={slow} />}
      {data && (
        <>
          <p>
            <strong>{`Capital dormido: ${money(data.dormant_value)}`}</strong>
            {` (${percentText(data.dormant_share_bps)} del inventario) · productos de ${data.dormant_from} días o más sin moverse`}
          </p>
          <ul className="reports-kpis">
            {data.buckets.map(bucket => (
              <li key={bucket.label}><span>{bucket.label}</span>{' '}<strong>{money(bucket.value)}</strong>{` · ${bucket.count}`}</li>
            ))}
          </ul>
          {data.products.length === 0 ? (
            <p>Nada lleva más de 30 días sin moverse.</p>
          ) : (
            <table className="reports-table">
              <thead><tr><th>Producto</th><th>Cantidad</th><th>Valor</th><th>Días sin moverse</th><th>Última venta</th><th>Qué hacer</th></tr></thead>
              <tbody>
                {data.products.map(product => (
                  <tr key={product.variant_id}>
                    <td>{product.product_name}{formatAttributes(product.attributes) ? ` (${formatAttributes(product.attributes)})` : ''}</td>
                    <td>{formatQty(product.stock_milli)}</td>
                    <td>{product.cost_missing ? 'Sin costo' : money(product.value)}</td>
                    <td>{product.days_idle}</td>
                    <td>{product.last_sale ?? 'Nunca'}</td>
                    <td>{product.days_idle <= 60 ? 'Ponlo en promoción o combo' : product.days_idle <= 90 ? 'Ofrécelo con descuento a quien ya lo compró' : 'Liquídalo o devuélvelo al proveedor, y no lo vuelvas a pedir'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {data.truncated && <p>Se muestran los 300 de mayor valor.</p>}
          <p><Link to="/inventory">Ir a Inventario</Link></p>
          <ReportCsvButton disabled={data.products.length === 0} buildReport={() => (data.products.length ? dormantCsv(data, decimals) : null)} />
        </>
      )}
    </section>
  );
}

export function SellerPerformanceReport({ filter }: { filter: ReportFilter }) {
  const { settings } = useSettings();
  const decimals = settings.currency_decimals;
  const { data, error, slow } = useReport<SellerPerformance>(
    () => getSellerPerformance(filter.date_from, filter.date_to),
    [filter.date_from, filter.date_to],
  );
  const money = (value: number) => formatMoney(value, undefined, decimals);
  const rows = data?.sellers ?? [];
  const worst = {
    returns: worstIndex(rows, row => row.return_rate_bps, true),
    credit: worstIndex(rows, row => row.credit_bps, true),
    discount: worstIndex(rows, row => row.discount_bps, true),
    effectiveness: worstIndex(rows, row => row.effectiveness_bps, false),
  };
  const mark = (index: number, target: number | null) => (target === index ? { 'data-worst': 'true', style: { fontWeight: 700 } } : {});
  const insights = sellerInsights(rows);

  return (
    <section className="reports-card" aria-labelledby="sellers-title">
      <h2 id="sellers-title">Quién rinde</h2>
      <p>{`Del ${filter.date_from} al ${filter.date_to}. Las devoluciones se muestran aparte: no cambian las ventas.`}</p>
      {error && <div className="reports-error" role="alert">{error}</div>}
      {!data && !error && <Waiting slow={slow} />}
      {data && rows.length === 0 && <p>No hay ventas en este período.</p>}
      {data && rows.length > 0 && (
        <>
          {insights.length > 0 && <ul>{insights.map(text => <li key={text}>{text}</li>)}</ul>}
          <table className="reports-table">
            <thead>
              <tr><th>Vendedor</th><th>Ventas</th><th>Tiquetes</th><th>Promedio por tiquete</th><th>Devuelto</th><th>Ventas netas</th><th>Fiado</th><th>Descuentos</th><th>Visitas con venta</th><th>Caja</th></tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={row.worker_id || 'pc'}>
                  <td>{row.worker_name}</td>
                  <td>{money(row.sales)}</td>
                  <td>{row.tickets}</td>
                  <td>{money(row.average_ticket)}</td>
                  <td {...mark(index, worst.returns)}>{`${money(row.returns)} (${percentText(row.return_rate_bps)})`}</td>
                  <td>{money(row.net_sales)}</td>
                  <td {...mark(index, worst.credit)}>{`${money(row.credit)} (${percentText(row.credit_bps)})`}</td>
                  <td {...mark(index, worst.discount)}>{`${money(row.discounts)} (${percentText(row.discount_bps)})`}</td>
                  <td {...mark(index, worst.effectiveness)}>{row.worker_id === '' ? '—' : `${row.visits_invoiced} de ${row.visits} (${percentText(row.effectiveness_bps)})`}</td>
                  <td>{row.worker_id === '' ? '—' : row.cash_shifts === 0 ? 'Sin cierres' : row.cash_difference === 0 ? 'Cuadró' : money(row.cash_difference)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <h3>Ventas por día de la semana</h3>
          <table className="reports-table">
            <thead><tr><th>Vendedor</th>{WEEKDAYS.map(day => <th key={day}>{day}</th>)}</tr></thead>
            <tbody>
              {rows.map(row => (
                <tr key={row.worker_id || 'pc'}><td>{row.worker_name}</td>{row.sales_by_weekday.map((value, day) => <td key={WEEKDAYS[day]}>{money(value)}</td>)}</tr>
              ))}
            </tbody>
          </table>
          <p>Solo las ventas traídas desde el celular tienen vendedor; las del computador salen como «Sin vendedor (PC)».</p>
          <p><Link to="/workers">Ir a Trabajadores para conversar con cada persona</Link></p>
          <ReportCsvButton disabled={rows.length === 0} buildReport={() => (rows.length ? sellersCsv(data, decimals) : null)} />
        </>
      )}
    </section>
  );
}

/** Pestaña «Cobros y capital»: cuentas por cobrar y mercancía parada. */
export default function CollectionsView({ filter }: { filter: ReportFilter }) {
  return (
    <>
      <SellerPerformanceReport filter={filter} />
      <FiadosAging />
      <DormantCapitalReport />
    </>
  );
}
