import { ReportCsvButton } from '../../../components/reports/ReportCsvButton';
import { useSettings } from '../../../context/AppContext';
import { getDiscountsReport, type DiscountsReport } from '../../../services/receivables.service';
import type { ReportFilter } from '../../../types/reports';
import { percentText } from '../../../utils/collections';
import { discountsCsv, discountsHeadline, highSellers } from '../../../utils/discountsReport';
import { formatMoney } from '../../../utils/format';
import { Waiting, useReport } from './shared';

export function DiscountsReportView({ filter }: { filter: ReportFilter }) {
  const { settings } = useSettings();
  const decimals = settings.currency_decimals;
  const { data, error, slow } = useReport<DiscountsReport>(
    () => getDiscountsReport(filter.date_from, filter.date_to),
    [filter.date_from, filter.date_to],
  );
  const money = (value: number) => formatMoney(value, undefined, decimals);

  return (
    <section className="reports-card" aria-labelledby="discounts-title">
      <h2 id="discounts-title">Descuentos y regalos</h2>
      <p>{`Del ${filter.date_from} al ${filter.date_to}. Quién rebaja o regala más.`}</p>
      {error && <div className="reports-error" role="alert">{error}</div>}
      {!data && !error && <Waiting slow={slow} />}
      {data && (
        <>
          <p><strong>{discountsHeadline(data, decimals)}</strong></p>
          {highSellers(data).map(text => <p key={text} role="alert">{text}</p>)}
          {data.rows.length > 0 && (
            <table className="reports-table">
              <thead><tr><th>Vendedor</th><th>Ventas</th><th>Descuentos</th><th>% de descuento</th><th>Regalos</th><th>Valor regalado</th></tr></thead>
              <tbody>
                {data.rows.map(row => (
                  <tr key={row.worker_id || 'pc'}>
                    <td>{row.worker_name}</td><td>{row.tickets}</td><td>{money(row.discount)}</td>
                    <td style={row.high ? { fontWeight: 700 } : undefined}>{percentText(row.discount_bps)}</td>
                    <td>{row.courtesy_count}</td><td>{money(row.courtesy_value)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <ReportCsvButton disabled={data.rows.length === 0} buildReport={() => (data.rows.length ? discountsCsv(data, decimals) : null)} />
        </>
      )}
    </section>
  );
}
