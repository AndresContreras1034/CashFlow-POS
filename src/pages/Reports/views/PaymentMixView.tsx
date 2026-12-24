import { Link } from 'react-router-dom';
import { ReportCsvButton } from '../../../components/reports/ReportCsvButton';
import { useSettings } from '../../../context/AppContext';
import { getPaymentMix, type PaymentMix } from '../../../services/receivables.service';
import type { ReportFilter } from '../../../types/reports';
import { percentText } from '../../../utils/collections';
import { formatMoney } from '../../../utils/format';
import { creditAlert, creditSentence, MIX_PARTS, mixShares, paymentMixCsv } from '../../../utils/paymentMix';
import { Waiting, useReport } from './shared';

export function PaymentMixReport({ filter }: { filter: ReportFilter }) {
  const { settings } = useSettings();
  const decimals = settings.currency_decimals;
  const { data, error, slow } = useReport<PaymentMix>(
    () => getPaymentMix(filter.date_from, filter.date_to),
    [filter.date_from, filter.date_to],
  );
  const money = (value: number) => formatMoney(value, undefined, decimals);

  return (
    <section className="reports-card" aria-labelledby="mix-title">
      <h2 id="mix-title">Cómo te pagan: contado y fiado</h2>
      <p>{`Del ${filter.date_from} al ${filter.date_to}. Las ventas del período, repartidas según cómo se pagaron.`}</p>
      {error && <div className="reports-error" role="alert">{error}</div>}
      {!data && !error && <Waiting slow={slow} />}
      {data && (
        <>
          <p role={creditAlert(data) ? 'alert' : undefined}><strong>{creditSentence(data)}</strong></p>
          {data.collection_bps !== null && (
            <p>{`De lo fiado en este período ya cobraste ${money(data.collected)} (${percentText(data.collection_bps)}).`}</p>
          )}
          {data.overpaid > 0 && <p>{`Hay ${money(data.overpaid)} cobrados de más en algunas ventas: revisa los pagos registrados.`}</p>}
          <ul className="reports-kpis">
            {MIX_PARTS.map(part => (
              <li key={part.key}><span>{part.label}</span>{' '}<strong>{money(data.totals[part.key])}</strong>{` · ${percentText(mixShares(data.totals)[part.key] * 10)}`}</li>
            ))}
          </ul>
          {data.months.map(month => {
            const shares = mixShares(month.totals);
            return (
              <div key={month.month}>
                <span>{month.month.slice(0, 7)}</span>
                <div role="img" aria-label={`Mezcla de pago de ${month.month.slice(0, 7)}`} style={{ display: 'flex', height: 14, borderRadius: 4, overflow: 'hidden' }}>
                  {MIX_PARTS.map(part => (shares[part.key] > 0 ? <div key={part.key} title={`${part.label} ${percentText(shares[part.key] * 10)}`} style={{ width: `${shares[part.key] / 10}%`, background: part.color }} /> : null))}
                </div>
              </div>
            );
          })}
          <p><Link to="/cuentas/cobrar">Ir a Fiados para cobrar lo pendiente</Link></p>
          <ReportCsvButton disabled={data.months.length === 0} buildReport={() => (data.months.length ? paymentMixCsv(data, decimals) : null)} />
        </>
      )}
    </section>
  );
}
