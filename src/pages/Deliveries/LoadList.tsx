import { useState } from 'react';
import { ReportCsvButton } from '../../components/reports/ReportCsvButton';
import { getDeliveryLoad, type LoadLine } from '../../services/deliveries.service';
import { formatQty } from '../../utils/quantity';

/** «Para alistar»: el total por producto de las entregas de un día, para cargar el pedido. */
export function LoadList({ date }: { date: string }) {
  const [lines, setLines] = useState<LoadLine[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const toggle = async () => {
    if (lines) { setLines(null); return; }
    try {
      setError(null);
      setLines(await getDeliveryLoad(date));
    } catch (cause) {
      setError(String(cause));
    }
  };
  const nameOf = (line: LoadLine) => (line.variant ? `${line.product_name} (${line.variant})` : line.product_name);

  return (
    <section className="deliveries-load" aria-label={`Para alistar el ${date}`}>
      <button type="button" className="btn" aria-expanded={lines !== null} onClick={() => void toggle()}>
        {lines ? 'Ocultar lo que hay que alistar' : 'Para alistar'}
      </button>
      {error && <p className="form-error" role="alert">{error}</p>}
      {lines && lines.length === 0 && <p className="deliveries-hint">No queda nada por alistar para este día.</p>}
      {lines && lines.length > 0 && (
        <>
          <strong>Para alistar · {date}</strong>
          <ul>
            {lines.map(line => (
              <li key={nameOf(line)}>
                <b>{formatQty(line.quantity_milli)}</b> {nameOf(line)}
                {line.short && <span className="deliveries-short"> · falta inventario</span>}
              </li>
            ))}
          </ul>
          <ReportCsvButton disabled={false} buildReport={() => ({
            filename: `para-alistar-${date}.csv`,
            headers: ['Producto', 'Cantidad', 'Pedidos', 'Aviso'],
            rows: lines.map(line => [nameOf(line), formatQty(line.quantity_milli), line.orders, line.short ? 'Falta inventario' : '']),
          })} />
        </>
      )}
    </section>
  );
}
