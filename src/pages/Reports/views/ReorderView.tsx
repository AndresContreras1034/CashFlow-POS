import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ReportCsvButton } from '../../../components/reports/ReportCsvButton';
import { ActionButton } from '../../../components/ui/ActionButton';
import { useSettings } from '../../../context/AppContext';
import { createListFromOrder } from '../../../services/reorderList';
import { getReorderReport, type ReorderReport } from '../../../services/receivables.service';
import {
  coverageText,
  lineName,
  orderMessage,
  reorderCsv,
  reorderHeadline,
  URGENCY_LABEL,
} from '../../../utils/collections';
import { formatMoney } from '../../../utils/format';
import { formatQty } from '../../../utils/quantity';
import { Waiting, useReport } from './shared';

const WINDOWS = [14, 28, 56] as const;

export function ReorderReportView() {
  const { settings } = useSettings();
  const decimals = settings.currency_decimals;
  const [windowDays, setWindowDays] = useState<number>(28);
  const [targetDays, setTargetDays] = useState<number>(14);
  const { data, error, slow } = useReport<ReorderReport>(
    () => getReorderReport({ windowDays, targetDays }),
    [windowDays, targetDays],
  );
  const money = (value: number) => formatMoney(value, undefined, decimals);

  return (
    <section className="reports-card" aria-labelledby="reorder-title">
      <h2 id="reorder-title">Qué comprar</h2>
      <p>Al día de hoy: lo que se vende y se está acabando, agrupado por proveedor.</p>
      <label>
        {'Mirar las ventas de los últimos '}
        <select value={windowDays} onChange={event => setWindowDays(Number(event.target.value))}>
          {WINDOWS.map(days => <option key={days} value={days}>{`${days} días`}</option>)}
        </select>
      </label>
      {' '}
      <label>
        {'Pedir para '}
        <select value={targetDays} onChange={event => setTargetDays(Number(event.target.value))}>
          {[7, 14, 21, 30].map(days => <option key={days} value={days}>{`${days} días más`}</option>)}
        </select>
      </label>
      {error && <div className="reports-error" role="alert">{error}</div>}
      {!data && !error && <Waiting slow={slow} />}
      {data && (
        <>
          <p><strong>{reorderHeadline(data, decimals)}</strong></p>
          {data.negative_stock > 0 && (
            <p>{`${data.negative_stock} productos tienen existencia negativa: revisa el inventario, se tomó como cero.`}</p>
          )}
          {data.suppliers.map(order => (
            <div key={order.supplier_id ?? 'none'}>
              <h3>{`${order.supplier_name} · llega en ~${order.lead_days} días · ${money(order.estimated_cost)}`}</h3>
              <table className="reports-table">
                <thead>
                  <tr><th>Producto</th><th>Hay</th><th>Vende por día</th><th>Alcanza para</th><th>En camino</th><th>Pedir</th><th>Costo estimado</th><th>Urgencia</th></tr>
                </thead>
                <tbody>
                  {order.lines.map(line => (
                    <tr key={line.variant_id}>
                      <td>{lineName(line)}{line.trend_changed ? ' · la venta cambió mucho esta semana' : ''}</td>
                      <td>{formatQty(Math.max(line.stock_milli, 0))}</td>
                      <td>{formatQty(line.daily_milli)}</td>
                      <td>{coverageText(line.coverage_days_x10)}</td>
                      <td>{line.incoming_milli > 0 ? formatQty(line.incoming_milli) : '—'}</td>
                      <td><strong>{line.suggested_qty}</strong></td>
                      <td>{line.cost_missing ? 'Sin costo' : money(line.estimated_cost)}</td>
                      <td>{URGENCY_LABEL[line.urgency]}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <ActionButton
                className="btn btn-ghost"
                action={async () => {
                  await navigator.clipboard.writeText(orderMessage(order));
                  return 'Pedido copiado';
                }}
                pendingLabel="Copiando…"
                errorPrefix="No se pudo copiar"
              >
                Copiar pedido
              </ActionButton>
              {' '}
              <ActionButton
                className="btn btn-primary"
                action={async () => {
                  await createListFromOrder(order, data.today);
                  return 'Lista de compra creada en Proveedores › Compras';
                }}
                pendingLabel="Creando…"
                errorPrefix="No se pudo crear la lista"
              >
                Crear lista de compra
              </ActionButton>
            </div>
          ))}
          {data.truncated && <p>Se muestran los productos más urgentes.</p>}
          <p><Link to="/suppliers/purchases">Ir a Compras para hacer el pedido</Link></p>
          <ReportCsvButton disabled={data.products === 0} buildReport={() => (data.products ? reorderCsv(data, decimals) : null)} />
        </>
      )}
    </section>
  );
}
