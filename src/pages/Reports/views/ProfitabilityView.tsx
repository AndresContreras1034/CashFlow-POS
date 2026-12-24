import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ReportCsvButton } from '../../../components/reports/ReportCsvButton';
import { useSettings } from '../../../context/AppContext';
import { getProfitability, type AbcClass, type ProfitabilityReport } from '../../../services/receivables.service';
import type { ReportFilter } from '../../../types/reports';
import { percentText } from '../../../utils/collections';
import { formatMoney } from '../../../utils/format';
import { formatQty } from '../../../utils/quantity';
import { advice, CLASS_LABEL, profitabilityCsv, profitHeadline, rowName } from '../../../utils/profitability';
import { Waiting, useReport } from './shared';

const SHOWN = 50;

export function ProfitabilityReportView({ filter }: { filter: ReportFilter }) {
  const { settings } = useSettings();
  const decimals = settings.currency_decimals;
  const [onlyClass, setOnlyClass] = useState<AbcClass | 'all'>('all');
  const { data, error, slow } = useReport<ProfitabilityReport>(
    () => getProfitability(filter.date_from, filter.date_to, filter.category_id ?? null),
    [filter.date_from, filter.date_to, filter.category_id],
  );
  const money = (value: number) => formatMoney(value, undefined, decimals);
  const rows = (data?.rows ?? []).filter(row => onlyClass === 'all' || row.class === onlyClass).slice(0, SHOWN);
  const toReview = data ? data.rows.filter(row => data.review_price.includes(row.variant_id)) : [];

  return (
    <section className="reports-card" aria-labelledby="profit-title">
      <h2 id="profit-title">Qué productos te dejan plata</h2>
      <p>{`Del ${filter.date_from} al ${filter.date_to}. Ganancia = lo vendido sin IVA menos lo que costó; solo cuenta lo que tiene costo registrado.`}</p>
      {error && <div className="reports-error" role="alert">{error}</div>}
      {!data && !error && <Waiting slow={slow} />}
      {data && (
        <>
          <p><strong>{profitHeadline(data, decimals)}</strong></p>
          {data.uncosted_units_milli > 0 && <p>{`${formatQty(data.uncosted_units_milli)} unidades vendidas no tienen costo y no entran en la ganancia.`}</p>}
          {toReview.length > 0 && (
            <>
              <h3>Revisa el precio de estos</h3>
              <ul>{toReview.map(row => <li key={row.variant_id}>{`${rowName(row)}: antes te costaba ${money(row.avg_sold_cost ?? 0)}, hoy ${money(row.cost_now)}`}</li>)}</ul>
            </>
          )}
          <label>
            {'Mostrar '}
            <select value={onlyClass} onChange={event => setOnlyClass(event.target.value as AbcClass | 'all')}>
              <option value="all">Todos</option>
              {(['A', 'B', 'C', 'None'] as const).map(c => <option key={c} value={c}>{CLASS_LABEL[c]}</option>)}
            </select>
          </label>
          <table className="reports-table">
            <thead><tr><th>Producto</th><th>Clase</th><th>Vendidas</th><th>Ganancia</th><th>Margen</th><th>Por unidad</th><th>Qué hacer</th></tr></thead>
            <tbody>
              {rows.map(row => (
                <tr key={row.variant_id}>
                  <td>{rowName(row)}</td><td>{row.class === 'None' ? '—' : row.class}</td><td>{formatQty(row.units_milli)}</td>
                  <td>{row.costed_revenue === 0 ? 'Sin costo' : money(row.profit)}</td><td>{percentText(row.margin_bps)}</td>
                  <td>{row.profit_per_unit === null ? '—' : money(row.profit_per_unit)}</td><td>{advice(row) ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {data.rows.length > SHOWN && <p>{`Se muestran ${SHOWN} de ${data.rows.length}; el CSV trae todos.`}</p>}
          <p><Link to="/inventory">Ir a Inventario para cambiar precios</Link></p>
          <ReportCsvButton disabled={data.rows.length === 0} buildReport={() => (data.rows.length ? profitabilityCsv(data, decimals) : null)} />
        </>
      )}
    </section>
  );
}
