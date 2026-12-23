import { formatMoney } from '../../utils/format';
import {
  cashByWorker, cashState, describeDifference, summarizeCash, type WorkdayCashRow,
} from '../../utils/workdayCash';
import './WorkdayCashCard.css';

interface Props {
  rows: WorkdayCashRow[];
  title?: string;
  /** Vendedores que trabajaron pero cuya jornada no trajo cuadre de caja. */
  withoutCash?: string[];
  /** `true`: una fila por vendedor con el total del periodo; `false`: una fila por turno. */
  perWorker?: boolean;
}

/** Caja del periodo: apertura, esperado, contado y la DIFERENCIA con un aviso visible si no cuadra. */
export function WorkdayCashCard({ rows, title = 'Caja', withoutCash = [], perWorker = false }: Props) {
  const totals = summarizeCash(rows);
  const state = cashState(totals.net);
  const warning = totals.withDifference > 0;
  return (
    <section className={`cash-card ${warning ? 'cash-card--warn' : ''}`} aria-label={title}>
      <header>
        <h3>{title}</h3>
        {rows.length > 0 && (
          <strong className={`cash-badge cash-badge--${state}`} role={warning ? 'alert' : 'status'}>
            {warning
              ? `${totals.withDifference === 1 ? '1 turno no cuadra' : `${totals.withDifference} turnos no cuadran`}`
              : 'Todo cuadra'}
          </strong>
        )}
      </header>

      {rows.length === 0 ? (
        <p className="cash-empty">Todavía no llegó ningún cuadre de caja de este periodo.</p>
      ) : (
        <>
          {warning && (
            <p className="cash-summary">
              {totals.shortage > 0 && <span className="cash-short">Faltan {formatMoney(totals.shortage)}</span>}
              {totals.shortage > 0 && totals.surplus > 0 && ' · '}
              {totals.surplus > 0 && <span className="cash-over">Sobran {formatMoney(totals.surplus)}</span>}
              {totals.shortage > 0 && totals.surplus > 0 && <> · Total: {describeDifference(totals.net)}</>}
            </p>
          )}
          <div className="cash-table-wrap">
            <table className="cash-table">
              <thead>
                <tr>
                  <th scope="col">{perWorker ? 'Vendedor' : 'Turno'}</th>
                  {!perWorker && <th scope="col">Arrancó con</th>}
                  {!perWorker && <th scope="col">Debía tener</th>}
                  {!perWorker && <th scope="col">Contó</th>}
                  <th scope="col">Diferencia</th>
                </tr>
              </thead>
              <tbody>
                {perWorker
                  ? cashByWorker(rows).map(item => (
                      <tr key={item.workerId}>
                        <th scope="row">{item.name}<small>{item.shifts} {item.shifts === 1 ? 'turno' : 'turnos'}</small></th>
                        <td className={`cash-diff cash-diff--${cashState(item.net)}`}>{describeDifference(item.net)}</td>
                      </tr>
                    ))
                  : rows.map(item => (
                      <tr key={`${item.device_id}-${item.shift_id}`}>
                        <th scope="row">
                          {item.worker_name ?? 'Vendedor sin nombre'}
                          {item.notes && <small>{item.notes}</small>}
                        </th>
                        <td>{formatMoney(item.opening_amount)}</td>
                        <td>{formatMoney(item.closing_expected)}</td>
                        <td>{formatMoney(item.closing_counted)}</td>
                        <td className={`cash-diff cash-diff--${cashState(item.difference)}`}>{describeDifference(item.difference)}</td>
                      </tr>
                    ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {withoutCash.length > 0 && (
        <p className="cash-missing">
          Sin cuadre de caja: {withoutCash.join(', ')}. Su jornada llegó sin los datos de apertura y conteo de caja.
        </p>
      )}
    </section>
  );
}
