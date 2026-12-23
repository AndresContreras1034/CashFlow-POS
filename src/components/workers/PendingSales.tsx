import { useEffect, useMemo, useRef, useState } from 'react';
import { useBandejaShortcuts } from '../../hooks/useBandejaShortcuts';
import { BandejaHelp } from '../ui/BandejaHelp';
import { BANDEJA_SHORTCUT_HELP } from '../../utils/bandejaShortcuts';
import {
  dismissWorkdaySale, retryWorkdayImport, type PendingSale,
} from '../../services/workdayImport.service';
import { BatchBar, type BatchDecision } from '../ui/BatchBar';
import { filterByWorker, pruneSelection, toggleSelection, workerOptions } from '../../utils/batch';
import { retryOutcome } from '../../utils/pendingSales';
import type { WorkdayImportReport } from '../../services/workdayImport.service';
import { ActionSpinner, ActionStatus } from '../ui/ActionButton';
import { useAction } from '../../hooks/useAction';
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
  const act = useAction();
  const sectionRef = useRef<HTMLElement>(null);
  useBandejaShortcuts(sectionRef);
  const [workerName, setWorkerName] = useState('');
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const visible = useMemo(() => filterByWorker(sales, workerName, sale => sale.worker_name), [sales, workerName]);
  const workers = useMemo(
    () => workerOptions(sales, sale => sale.worker_name, sale => sale.worker_name),
    [sales],
  );
  useEffect(() => {
    setSelected(current => pruneSelection(current, visible.map(keyOf)));
  }, [visible]);
  const chosen = visible.filter(sale => selected.has(keyOf(sale)));
  // Un reintento vuelve a probar TODA la jornada: dentro de un lote se pide una vez por jornada.
  const batchReports = useMemo(() => new Map<string, Promise<WorkdayImportReport>>(), [sales]);
  const performBatch = async (sale: PendingSale, decision: BatchDecision, why: string) => {
    if (decision === 'approve') {
      const exportKey = `${sale.device_id}:${sale.export_id}`;
      if (!batchReports.has(exportKey)) batchReports.set(exportKey, retryWorkdayImport(sale.device_id, sale.export_id));
      const outcome = retryOutcome(await batchReports.get(exportKey)!, sale.source_sale_id);
      return outcome.ok ? undefined : { error: outcome.text };
    }
    await dismissWorkdaySale(sale.device_id, sale.export_id, sale.source_sale_id, why);
    return undefined;
  };
  const [working, setWorking] = useState<{ key: string; text: string } | null>(null);
  const busy = act.pending;
  const [dismissing, setDismissing] = useState<string | null>(null);
  const [reason, setReason] = useState('');

  const run = (sale: PendingSale, action: () => Promise<string>, pendingText: string, failure: string) => {
    setWorking({ key: keyOf(sale), text: pendingText });
    return act.run(async () => {
      const message = await action();
      await onReload();
      return message;
    }, { errorPrefix: failure }).finally(() => setWorking(null));
  };

  const retry = (sale: PendingSale) => run(sale, async () => {
    const report = await retryWorkdayImport(sale.device_id, sale.export_id);
    return retryOutcome(report, sale.source_sale_id).text;
  }, 'Reintentando…', 'No se pudo reintentar');

  const dismiss = (sale: PendingSale) => run(sale, async () => {
    await dismissWorkdaySale(sale.device_id, sale.export_id, sale.source_sale_id, reason.trim());
    setDismissing(null);
    setReason('');
    return 'Venta descartada. Quedó registrada en Auditoría.';
  }, 'Descartando…', 'No se pudo descartar');

  return (
    <section className="sync-card" aria-label="Ventas por resolver" ref={sectionRef}>
      <header>
        <div>
          <h2>Ventas por resolver</h2>
          <p>Ventas de jornadas recibidas que no se guardaron. «Reintentar» vuelve a probar las de ese día.</p>
        </div>
      </header>
      <ActionStatus state={act.state} message={act.message} banner />
      {sales.length === 0 && <p>No hay ventas por resolver.</p>}
      {sales.length > 0 && (
        <BatchBar
          words={{
            one: 'venta', many: 'ventas',
            approvedOne: 'venta resuelta', approvedMany: 'ventas resueltas',
            rejectedOne: 'venta descartada', rejectedMany: 'ventas descartadas',
          }}
          approveLabel="Reintentar seleccionadas"
          rejectLabel="Descartar seleccionadas"
          rejectNeedsReason
          confirmNote={chosen.some(sale => !sale.retryable)
            ? `${chosen.filter(sale => !sale.retryable).length} de ellas traen un dato inválido y no se pueden reintentar: si las reintentas, aparecerán como fallidas.`
            : undefined}
          visible={visible.length}
          workers={workers}
          workerId={workerName}
          onWorker={setWorkerName}
          onSelectAll={() => setSelected(new Set(visible.map(keyOf)))}
          onClear={() => setSelected(new Set())}
          items={chosen}
          labelOf={sale => `${sale.worker_name} · ${sale.invoice ?? sale.store_name ?? sale.source_sale_id}`}
          perform={performBatch}
          onFinished={() => onReload()}
        />
      )}
      {sales.length > 0 && <BandejaHelp text={BANDEJA_SHORTCUT_HELP.replace('aplicar/aprobar', 'reintentar').replace('rechazar', 'descartar')} applyLabel="reintenta" rejectLabel="descarta (pide el motivo)" />}
      <ul className="sync-list">
        {visible.map(sale => (
          <li key={keyOf(sale)} data-bandeja-item>
            <label className="batch-select">
              <input
                type="checkbox"
                aria-label={`Elegir para el lote: ${sale.worker_name} ${sale.invoice ?? sale.store_name ?? ''}`.trim()}
                checked={selected.has(keyOf(sale))}
                onChange={() => setSelected(current => toggleSelection(current, keyOf(sale)))}
              />
            </label>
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
                  <button type="button" className="workers-button action-btn" disabled={busy || !reason.trim()} aria-busy={busy} onClick={() => void dismiss(sale)}>
                    {busy && working?.key === keyOf(sale) && <ActionSpinner />}<span>{busy && working?.key === keyOf(sale) ? working.text : 'Descartar venta'}</span>
                  </button>
                  <button type="button" className="workers-button" onClick={() => setDismissing(null)}>Cancelar</button>
                </div>
              ) : (
                <div className="sync-actions">
                  {sale.retryable && (
                    <button type="button" className="workers-button workers-button--primary action-btn" data-bandeja-action="apply" disabled={busy} aria-busy={busy} onClick={() => void retry(sale)}>
                      {busy && working?.key === keyOf(sale) && <ActionSpinner />}<span>{busy && working?.key === keyOf(sale) ? working.text : 'Reintentar'}</span>
                    </button>
                  )}
                  <button type="button" className="workers-button" data-bandeja-action="reject" disabled={busy} onClick={() => { setDismissing(keyOf(sale)); setReason(''); }}>Descartar…</button>
                </div>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
