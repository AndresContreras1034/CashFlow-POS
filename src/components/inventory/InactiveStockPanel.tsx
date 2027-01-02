import { useEffect, useState } from 'react';
import { listInactiveStock, type InactiveStockReport } from '../../services/inventory.service';
import { errorMessage } from '../../utils/audit';
import { formatMoney } from '../../utils/format';
import { formatQty } from '../../utils/quantity';
import './InactiveStockPanel.css';

/**
 * ADM-15: productos o variantes desactivados que todavía tienen existencias. No cuentan en las
 * alertas ni en los paneles de siempre: aquí se ve el capital inmovilizado (a costo) y si una venta
 * tardía del celular dejó stock negativo.
 */
export function InactiveStockPanel() {
  const [report, setReport] = useState<InactiveStockReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    listInactiveStock().then(setReport).catch(cause => setError(errorMessage(cause)));
  }, []);

  if (error) return <p className="form-error" role="alert">{error}</p>;
  if (!report) return <p role="status">Cargando…</p>;
  const { rows, totals } = report;
  return (
    <section className="inactive-stock" aria-label="Inactivos con stock">
      <p className="form-hint">
        Productos o variantes que desactivaste pero todavía tienen unidades. Para sacarlos de aquí, véndelos,
        ajusta el stock o vuelve a activarlos desde Productos (filtro «Inactivos»).
      </p>
      <p role="status">
        <strong>{formatMoney(totals.immobilized_value)}</strong> inmovilizados a costo en {totals.variants} variante(s)
        {totals.negative_variants > 0 && <> · <b>{totals.negative_variants} con stock negativo</b> (se vendieron después de desactivarlas)</>}
      </p>
      {rows.length === 0 ? <p>No hay inactivos con stock.</p> : (
        <table className="debts-table">
          <thead>
            <tr><th>Producto</th><th>Variante</th><th>Desactivado</th><th className="debts-num">Stock</th><th className="debts-num">Costo</th><th className="debts-num">Valor</th></tr>
          </thead>
          <tbody>
            {rows.map(row => (
              <tr key={row.variant_id} className={row.stock_milli < 0 ? 'inactive-negative' : undefined}>
                <td>{row.product_name}</td>
                <td>{row.variant_label || '—'}</td>
                <td>{row.inactive_level === 'product' ? 'El producto' : 'Solo la variante'}</td>
                <td className="debts-num">{row.stock_milli < 0 ? `${formatQty(row.stock_milli)} (negativo)` : formatQty(row.stock_milli)}</td>
                <td className="debts-num">{formatMoney(row.cost)}</td>
                <td className="debts-num"><strong>{formatMoney(row.value)}</strong></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
