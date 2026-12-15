import type { ReportCsv } from '../../utils/reportExport';
import { ReportCsvButton } from '../reports/ReportCsvButton';
import { restockCsv, type RestockRow, type RestockSummary } from '../../utils/restockOrder';
import { fileMoment } from '../../utils/fileNames';
import './RestockPanel.css';

interface Props {
  rows: RestockRow[];
  summary: RestockSummary;
  businessName: string | null | undefined;
}

const day = (value: string | null) => (value ? `${value.slice(8, 10)}/${value.slice(5, 7)}/${value.slice(0, 4)}` : '—');
const num = (value: number | null) => (value === null ? '—' : value.toLocaleString('es-CO'));

const print = () => {
  document.body.classList.add('printing-restock');
  const done = () => { document.body.classList.remove('printing-restock'); window.removeEventListener('afterprint', done); };
  window.addEventListener('afterprint', done);
  window.print();
};

export function RestockPanel({ rows, summary, businessName }: Props) {
  const range = summary.dateFrom === summary.dateTo ? day(summary.dateFrom) : `${day(summary.dateFrom)} – ${day(summary.dateTo)}`;
  const buildReport = (): ReportCsv => restockCsv(rows, businessName, fileMoment());
  return (
    <section className="sync-card restock-panel" role="alert" aria-label="Pedido para reponer">
      <header>
        <div>
          <h2>Pedido para reponer{businessName ? ` · ${businessName}` : ''}</h2>
          <p>Las ventas se guardaron. Estos productos quedaron en negativo: repón para cubrir el faltante.</p>
        </div>
        <div className="restock-actions">
          <ReportCsvButton disabled={rows.length === 0} buildReport={buildReport} />
          <button type="button" className="btn btn-ghost" onClick={print}>Imprimir</button>
        </div>
      </header>
      <dl className="restock-summary">
        <div><dt>Productos con faltante</dt><dd>{summary.products}</dd></div>
        <div><dt>Unidades a pedir</dt><dd>{num(summary.unitsToOrder)}</dd></div>
        <div><dt>Ventas importadas</dt><dd>{summary.salesImported}</dd></div>
        <div><dt>Fechas</dt><dd>{range}</dd></div>
      </dl>
      <div className="restock-table-wrap">
        <table className="restock-table">
          <thead>
            <tr>
              <th>Producto</th><th>Código</th>
              <th className="num">Stock antes</th><th className="num">Vendidas</th>
              <th className="num">Stock resultante</th><th className="num">Faltante</th>
              <th className="num">Pedir (sugerido)</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(row => (
              <tr key={row.barcode}>
                <td>{row.name}</td>
                <td className="code">{row.barcode}</td>
                <td className="num">{num(row.before)}</td>
                <td className="num">{num(row.sold)}</td>
                <td className="num neg">{num(row.after)}</td>
                <td className="num">{num(row.shortfall)}</td>
                <td className="num strong">{num(row.suggested)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="restock-note">Cantidad sugerida = faltante + 20 % de margen (o faltante + mínimo de stock del producto, si lo tiene).</p>
    </section>
  );
}
