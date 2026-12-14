import { useState } from 'react';
import {
  dismissWorkdaySale, retryWorkdayImport, type PendingSale,
} from '../../services/workdayImport.service';
import { formatMoney } from '../../utils/format';
import { pendingAdvice } from '../../utils/pendingSales';
import { clockTime } from '../../utils/workday';

interface Props {
  sales: PendingSale[];
  onReload: () => Promise<void>;
}

const day = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

const keyOf = (sale: PendingSale) => `${sale.device_id}:${sale.export_id}:${sale.source_sale_id}`;

export function PendingSales({ sales, onReload }: Props) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dismissing, setDismissing] = useState<string | null>(null);
  const [reason, setReason] = useState('');

  const run = async (action: () => Promise<string>) => {
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      setNotice(await action());
      await onReload();
    } catch (cause) {
      setError(String(cause));
    } finally {
      setBusy(false);
    }
  };

  const retry = (sale: PendingSale) => run(async () => {
    const report = await retryWorkdayImport(sale.device_id, sale.export_id);
    const still = report.rejected.find(item => item.source_sale_id === sale.source_sale_id);
    if (still) return `Sigue pendiente: ${still.reason}`;
    const known = report.skipped.find(item => item.source_sale_id === sale.source_sale_id);
    if (known) return `No se guardó: ${known.reason}`;
    const negative = report.negative_stock.map(item => `${item.name} (${item.stock})`).join(', ');
    return `Resuelta.${negative ? ` Quedaron en negativo: ${negative}.` : ''}`;
  });

  const dismiss = (sale: PendingSale) => run(async () => {
    await dismissWorkdaySale(sale.device_id, sale.export_id, sale.source_sale_id, reason.trim());
    setDismissing(null);
    setReason('');
    return 'Venta descartada. Quedó registrada en Auditoría.';
  });

  return (
    <section className="sync-card" aria-label="Ventas por resolver">
      <header>
        <div>
          <h2>Ventas por resolver</h2>
          <p>Ventas de jornadas recibidas que no se guardaron. «Reintentar» vuelve a probar las de ese día.</p>
        </div>
      </header>
      {notice && <p className="sync-notice" role="status">{notice}</p>}
      {error && <p className="workers-form-error" role="alert">{error}</p>}
      {sales.length === 0 && <p>No hay ventas por resolver.</p>}
      <ul className="sync-list">
        {sales.map(sale => (
          <li key={keyOf(sale)}>
            <div>
              <strong>
                {sale.worker_name} · {sale.created_at
                  ? `${day(sale.created_at)}, ${clockTime(sale.created_at)}`
                  : 'sin fecha'}
              </strong>
              <small>
                {sale.store_name ?? 'Consumidor final'} · {sale.total === null ? 'sin total' : formatMoney(sale.total)}
                {sale.invoice ? ` · factura ${sale.invoice}` : ''}
              </small>
              {sale.items.length > 0 && <small>{sale.items.join(', ')}</small>}
              <small className="sync-error">{sale.reason}</small>
              <small className="sync-warning">{pendingAdvice(sale.reason, sale.retryable)}</small>
              {dismissing === keyOf(sale) ? (
                <div className="sync-actions">
                  <input
                    className="form-input"
                    autoFocus
                    maxLength={200}
                    aria-label="Motivo para descartar"
                    placeholder="Motivo para descartar (obligatorio)"
                    value={reason}
                    onChange={event => setReason(event.target.value)}
                  />
                  <button type="button" className="workers-button" disabled={busy || !reason.trim()} onClick={() => void dismiss(sale)}>Descartar venta</button>
                  <button type="button" className="workers-button" onClick={() => setDismissing(null)}>Cancelar</button>
                </div>
              ) : (
                <div className="sync-actions">
                  {sale.retryable && (
                    <button type="button" className="workers-button workers-button--primary" disabled={busy} onClick={() => void retry(sale)}>Reintentar</button>
                  )}
                  <button type="button" className="workers-button" disabled={busy} onClick={() => { setDismissing(keyOf(sale)); setReason(''); }}>Descartar…</button>
                </div>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
