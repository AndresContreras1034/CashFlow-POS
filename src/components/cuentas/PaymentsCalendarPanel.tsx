import React, { useEffect, useState } from 'react';
import { getPaymentsCalendar, type PaymentsCalendar } from '../../services/paymentsCalendar.service';
import { errorMessage } from '../../utils/audit';
import { formatMoney } from '../../utils/format';
import { groupByDate, KIND_LABEL, whenText } from '../../utils/paymentsCalendar';

const RANGES = [7, 30, 60, 90] as const;

/** ADM-21: nómina, deudas y fiados por fecha en una sola lista. Solo lectura. */
export const PaymentsCalendarPanel: React.FC = () => {
  const [days, setDays] = useState<number>(30);
  const [data, setData] = useState<PaymentsCalendar | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setError(null);
    getPaymentsCalendar(days)
      .then(result => { if (alive) setData(result); })
      .catch(cause => { if (alive) setError(errorMessage(cause)); });
    return () => { alive = false; };
  }, [days]);

  return (
    <section className="cuentas-calendar" aria-label="Calendario de pagos">
      <div className="cuentas-calendar-head">
        <label>
          {'Próximos '}
          <select value={days} onChange={event => setDays(Number(event.target.value))}>
            {RANGES.map(range => <option key={range} value={range}>{`${range} días`}</option>)}
          </select>
        </label>
        {data && (
          <span className="tabular">
            {`Por pagar ${formatMoney(data.to_pay_total)} · Por cobrar ${formatMoney(data.to_collect_total)}`}
          </span>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {!data && !error && <p role="status">Cargando calendario…</p>}
      {data && data.entries.length === 0 && <p>No hay pagos ni cobros en este rango.</p>}
      {data && groupByDate(data.entries).map(group => (
        <div key={group.date} className="cuentas-calendar-day">
          <h3>{group.date}</h3>
          <ul>
            {group.items.map((entry, index) => (
              <li key={`${entry.kind}-${entry.debt_id ?? index}`} className={entry.overdue ? 'cuentas-calendar-overdue' : undefined}>
                <strong>{KIND_LABEL[entry.kind]}</strong>
                {` · ${entry.title}`}
                {entry.amount !== null && <span className="tabular">{` · ${formatMoney(entry.amount)}`}</span>}
                {` · ${whenText(data.today, entry)}`}
              </li>
            ))}
          </ul>
        </div>
      ))}
      {data?.debts_truncated && <p>Hay más deudas de las que se muestran; ordénalas en «Por pagar».</p>}
    </section>
  );
};
