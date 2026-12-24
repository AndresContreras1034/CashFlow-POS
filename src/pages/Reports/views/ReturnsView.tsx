import { Link } from 'react-router-dom';
import { ReportCsvButton } from '../../../components/reports/ReportCsvButton';
import { useSettings } from '../../../context/AppContext';
import { getReturnsReport, type ReturnsReport } from '../../../services/receivables.service';
import type { ReportFilter } from '../../../types/reports';
import { percentText } from '../../../utils/collections';
import { formatMoney } from '../../../utils/format';
import { formatQty } from '../../../utils/quantity';
import { lostHeadline, productLabel, REASON_INFO, reasonLabel, returnsCsv } from '../../../utils/returnsReport';
import { Waiting, useReport } from './shared';

export function ReturnsReportView({ filter }: { filter: ReportFilter }) {
  const { settings } = useSettings();
  const decimals = settings.currency_decimals;
  const { data, error, slow } = useReport<ReturnsReport>(
    () => getReturnsReport(filter.date_from, filter.date_to),
    [filter.date_from, filter.date_to],
  );
  const money = (value: number) => formatMoney(value, undefined, decimals);

  return (
    <section className="reports-card" aria-labelledby="returns-title">
      <h2 id="returns-title">Devoluciones: qué, por qué y de quién</h2>
      <p>{`Del ${filter.date_from} al ${filter.date_to}. Cuenta las devoluciones hechas en estas fechas, aunque la venta sea anterior.`}</p>
      {error && <div className="reports-error" role="alert">{error}</div>}
      {!data && !error && <Waiting slow={slow} />}
      {data && (
        <>
          <p><strong>{lostHeadline(data, decimals)}</strong></p>
          {data.waste_units_without_cost > 0 && <p>{`${data.waste_units_without_cost} unidades de merma no tenían costo registrado y no suman a la pérdida.`}</p>}
          {data.total_units > 0 && (
            <>
              <h3>Por motivo</h3>
              <ul>
                {data.by_reason.map(reason => (
                  <li key={reason.reason_code}>{`${reasonLabel(reason.reason_code)}: ${money(reason.value)} (${reason.units} unid.) — ${REASON_INFO[reason.reason_code]?.hint ?? ''}`}</li>
                ))}
              </ul>
              <h3>Productos que más se devuelven</h3>
              <table className="reports-table">
                <thead><tr><th>Producto</th><th>Devueltas</th><th>Valor</th><th>A merma</th><th>Vendidas</th><th>% devuelto</th></tr></thead>
                <tbody>
                  {data.by_product.map(row => (
                    <tr key={row.variant_id}>
                      <td>{productLabel(row)}</td><td>{row.units}</td><td>{money(row.value)}</td><td>{row.waste_units}</td>
                      <td>{formatQty(row.sold_milli)}</td><td>{percentText(row.rate_bps)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <h3>Por vendedor</h3>
              <ul>
                {data.by_seller.map(seller => (
                  <li key={seller.worker_id || 'pc'}>{`${seller.worker_name}: ${money(seller.value)}${seller.rate_bps === null ? '' : ` (${percentText(seller.rate_bps)} de sus ventas)`}`}</li>
                ))}
              </ul>
            </>
          )}
          <p><Link to="/returns">Ir a Devoluciones</Link></p>
          <ReportCsvButton disabled={data.by_product.length === 0} buildReport={() => (data.by_product.length ? returnsCsv(data, decimals) : null)} />
        </>
      )}
    </section>
  );
}
