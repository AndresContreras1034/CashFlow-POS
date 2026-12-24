import { ReportCsvButton } from '../../../components/reports/ReportCsvButton';
import { useSettings } from '../../../context/AppContext';
import { getWeeklyComparison, type WeeklyComparison } from '../../../services/receivables.service';
import { formatMoney } from '../../../utils/format';
import { barHeights, WEEKDAY_SHORT, weeklyCsv, weeklySentence } from '../../../utils/weekly';
import { Waiting, useReport } from './shared';

export function WeeklyComparisonView() {
  const { settings } = useSettings();
  const decimals = settings.currency_decimals;
  const { data, error, slow } = useReport<WeeklyComparison>(() => getWeeklyComparison(), []);
  const money = (value: number) => formatMoney(value, undefined, decimals);
  const heights = data ? barHeights(data) : [];

  return (
    <section className="reports-card" aria-labelledby="weekly-title">
      <h2 id="weekly-title">Esta semana contra la pasada y contra hace un año</h2>
      <p>Al día de hoy, comparando los mismos días (lunes a domingo).</p>
      {error && <div className="reports-error" role="alert">{error}</div>}
      {!data && !error && <Waiting slow={slow} />}
      {data && (
        <>
          <p><strong>{weeklySentence(data)}</strong></p>
          <div role="img" aria-label="Ventas de las últimas 8 semanas" style={{ display: 'flex', alignItems: 'flex-end', gap: 8, height: 120 }}>
            {data.weeks.map((week, index) => (
              <div key={week.week_start} style={{ flex: 1, textAlign: 'center' }} title={`${week.week_start}: ${money(week.current.sales)} (hace un año ${money(week.year_ago.sales)})`}>
                <div style={{ display: 'flex', alignItems: 'flex-end', gap: 2, height: 96 }}>
                  <div style={{ flex: 1, height: `${heights[index].current}%`, background: '#1565c0' }} />
                  <div style={{ flex: 1, height: `${heights[index].yearAgo}%`, background: '#bdbdbd' }} />
                </div>
                <small>{week.week_start.slice(5)}</small>
              </div>
            ))}
          </div>
          <p><small>Azul: esa semana. Gris: la misma semana de hace un año.</small></p>
          <table className="reports-table">
            <thead><tr><th>Día</th><th>Esta semana</th><th>Semana pasada</th><th>Hace un año</th></tr></thead>
            <tbody>
              {data.days.map(day => (
                <tr key={day.date}>
                  <td>{`${WEEKDAY_SHORT[day.weekday - 1]} ${day.date.slice(5)}`}</td>
                  <td>{day.this_week ? money(day.this_week.sales) : '—'}</td>
                  <td>{money(day.last_week.sales)}</td>
                  <td>{money(day.year_ago.sales)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <ReportCsvButton disabled={data.weeks.length === 0} buildReport={() => weeklyCsv(data, decimals)} />
        </>
      )}
    </section>
  );
}
