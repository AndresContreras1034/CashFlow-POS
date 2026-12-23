import { useEffect, useState } from 'react';
import { getSaleReturn, listSaleReturns } from '../../services/returns.service';
import { listSellerReturnReportsForSale } from '../../services/sellerReports.service';
import type { ReturnDetail } from '../../types/returns';
import type { SellerReport } from '../../types/sellerReports';
import { errorMessage } from '../../utils/audit';
import { formatMoney } from '../../utils/format';
import { DESTINATION_LABELS, REASON_LABELS, STATUS_LABELS, sellerReasonLabel } from '../../utils/returns';
import { unitsWithBoxes } from '../../utils/saleMarks';
import { KIND_LABELS, VALIDATION_LABELS } from '../../utils/sellerReports';
import './SaleReturnsSection.css';

const when = (iso: string) => new Intl.DateTimeFormat('es-CO', {
  dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Bogota',
}).format(new Date(iso));

/** Informes de vendedores vinculados a la venta y devoluciones de dinero. Solo lectura. */
export function SaleReturnsView({ reports, returns }: { reports: SellerReport[]; returns: ReturnDetail[] }) {
  if (reports.length === 0 && returns.length === 0) return null;
  return (
    <section className="sale-returns" aria-label="Devoluciones y arrepentimientos">
      <h3>Devoluciones y arrepentimientos</h3>

      {reports.length > 0 && (
        <>
          <h4>Informes del vendedor</h4>
          <ul className="sale-returns__list">
            {reports.map(report => (
              <li key={report.id} className={`sale-returns__item sale-returns__item--${report.kind}`}>
                <header>
                  <strong>{KIND_LABELS[report.kind]}</strong>
                  <span className="sale-returns__badge">{VALIDATION_LABELS[report.validation_status]}</span>
                </header>
                <p className="sale-returns__meta">
                  {report.worker_name} · {sellerReasonLabel(report.reason_code)} · informado {when(report.reported_at)}
                  {report.validated_at ? ` · validó ${report.validated_by ?? 'el administrador'} ${when(report.validated_at)}` : ''}
                </p>
                {report.note && <p className="sale-returns__note">«{report.note}»</p>}
                <table className="sale-returns__table">
                  <thead>
                    <tr><th>Producto</th><th>Informado</th><th>Aceptado</th></tr>
                  </thead>
                  <tbody>
                    {report.items.map((item, index) => (
                      <tr key={item.id ?? `${item.product_id}-${index}`}>
                        <td>{item.variant_name ?? item.name}</td>
                        <td>{unitsWithBoxes(item.quantity, item.units_per)}</td>
                        <td>{item.accepted_qty == null ? '—' : unitsWithBoxes(item.accepted_qty, item.units_per)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="sale-returns__meta">
                  {report.stock_applied ? 'El stock ya volvió al inventario.' : 'El stock aún no se ha repuesto por este informe.'}
                  {' '}{report.money_returned ? 'Ya tiene devolución de dinero.' : 'Sin devolución de dinero todavía.'}
                </p>
              </li>
            ))}
          </ul>
        </>
      )}

      {returns.length > 0 && (
        <>
          <h4>Devoluciones de dinero</h4>
          <ul className="sale-returns__list">
            {returns.map(item => (
              <li key={item.id} className={`sale-returns__item sale-returns__item--${item.status}`}>
                <header>
                  <strong>Devolución #{item.id} · {formatMoney(item.total_value)}</strong>
                  <span className="sale-returns__badge">{STATUS_LABELS[item.status]}</span>
                </header>
                <p className="sale-returns__meta">
                  {item.return_date} · {REASON_LABELS[item.reason_code]}{item.reason_note ? ` — ${item.reason_note}` : ''}
                  {' '}· registró {item.created_by}
                  {item.status === 'voided' ? ` · anulada${item.voided_by ? ` por ${item.voided_by}` : ''}${item.void_reason ? `: ${item.void_reason}` : ''}` : ''}
                </p>
                <table className="sale-returns__table">
                  <thead>
                    <tr><th>Producto</th><th>Cantidad</th><th>Destino</th><th>Valor</th></tr>
                  </thead>
                  <tbody>
                    {item.items.map(line => (
                      <tr key={line.id}>
                        <td>{line.product_name}</td>
                        <td>{unitsWithBoxes(line.quantity, null)}</td>
                        <td>{DESTINATION_LABELS[line.destination]}</td>
                        <td>{formatMoney(line.value)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

export function SaleReturnsSection({ saleId }: { saleId: number }) {
  const [data, setData] = useState<{ reports: SellerReport[]; returns: ReturnDetail[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setData(null);
    setError(null);
    (async () => {
      const [reports, list] = await Promise.all([
        listSellerReturnReportsForSale(saleId),
        listSaleReturns({ sale_id: saleId, page_size: 50 }),
      ]);
      const returns = await Promise.all(list.data.map(row => getSaleReturn(row.id)));
      if (live) setData({ reports, returns });
    })().catch(cause => { if (live) setError(errorMessage(cause)); });
    return () => { live = false; };
  }, [saleId]);
  if (error) return <p className="sale-returns__error" role="alert">No se pudieron leer las devoluciones: {error}</p>;
  if (!data) return null;
  return <SaleReturnsView reports={data.reports} returns={data.returns} />;
}
