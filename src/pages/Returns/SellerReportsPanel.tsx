import { dismissRows } from '../../utils/dismissed';
import { localDay } from '../../utils/localDay';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { EmptyState } from '../../components/ui/EmptyState';
import { Modal } from '../../components/ui/Modal';
import { Skeleton } from '../../components/ui/Skeleton';
import { ActionSpinner } from '../../components/ui/ActionButton';
import { playSound } from '../../utils/sound';
import {
  linkSellerReturnReport,
  listRejectedSellerReturnReports,
  listSellerReturnReports,
  resolveSellerReturnReport,
  returnMoneyForSellerReport,
  searchSalesForReturnReport,
  unlinkSellerReturnReport,
  validateSellerReturnReport,
} from '../../services/sellerReports.service';
import type { ReturnDetail } from '../../types/returns';
import type {
  CandidateSale,
  RejectedSellerReport,
  SaleLink,
  SellerReport,
  SellerReportFilter,
  SellerReportKind,
  SellerReportList,
  ValidationStatus,
} from '../../types/sellerReports';
import { ReadError } from '../../components/ui/ReadError';
import { useRead } from '../../hooks/useRead';
import { lastValue } from '../../utils/readState';
import { errorMessage } from '../../utils/audit';
import { sellerReasonLabel } from '../../utils/returns';
import {
  KIND_LABELS,
  SALE_LINK_LABELS,
  VALIDATION_LABELS,
  acceptedUnits,
  batchAcceptBlock,
  buildSuggestion,
  isAwaitingValidation,
  canReturnMoney,
  needsSaleConfirmation,
  saleLabel,
  totalUnits,
} from '../../utils/sellerReports';
import { formatMoney } from '../../utils/format';
import { actorField } from '../../utils/preferences';
import { NewReturnModal } from './NewReturnModal';
import { BatchBar, type BatchDecision } from '../../components/ui/BatchBar';
import { pruneSelection, toggleSelection } from '../../utils/batch';
import './SellerReports.css';

const PAGE_SIZE = 20;

interface Applied {
  validation: '' | ValidationStatus;
  workerId: string;
  store: string;
  dateFrom: string;
  dateTo: string;
  kind: '' | SellerReportKind;
  saleLink: '' | SaleLink;
  product: string;
}

const EMPTY: Applied = {
  validation: 'por_validar', workerId: '', store: '', dateFrom: '', dateTo: '',
  kind: '', saleLink: '', product: '',
};

const toFilter = (a: Applied): SellerReportFilter => ({
  validation: a.validation || undefined,
  worker_id: a.workerId || undefined,
  store: a.store.trim() || undefined,
  date_from: a.dateFrom || undefined,
  date_to: a.dateTo || undefined,
  kind: a.kind || undefined,
  sale_link: a.saleLink || undefined,
  product: a.product.trim() || undefined,
});

interface Props {
  onPendingChange: (pending: number) => void;
  /** Se creó una devolución real desde un informe: el listado de devoluciones debe recargarse. */
  onReturnCreated: () => void;
}

export function SellerReportsPanel({ onPendingChange, onReturnCreated }: Props) {
  const [draft, setDraft] = useState<Applied>(EMPTY);
  const [applied, setApplied] = useState<Applied>(EMPTY);
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<SellerReportList | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [openId, setOpenId] = useState<number | null>(null);
  const [creatingFor, setCreatingFor] = useState<SellerReport | null>(null);
  const rejectedRead = useRead(listRejectedSellerReturnReports, [reload]);
  const rejected: RejectedSellerReport[] = lastValue(rejectedRead.state) ?? [];
  const request = useRef(0);
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set());

  useEffect(() => {
    const id = ++request.current;
    setLoading(true);
    setError(null);
    listSellerReturnReports({ ...toFilter(applied), page, page_size: PAGE_SIZE })
      .then(response => {
        if (id !== request.current) return;
        setResult(response);
        onPendingChange(response.pending_total);
      })
      .catch(cause => { if (id === request.current) setError(errorMessage(cause)); })
      .finally(() => { if (id === request.current) setLoading(false); });
  }, [applied, page, reload, onPendingChange]);

  const refresh = useCallback(() => setReload(value => value + 1), []);
  const rangeInvalid = !!draft.dateFrom && !!draft.dateTo && draft.dateFrom > draft.dateTo;
  const hasFilters = JSON.stringify(applied) !== JSON.stringify(EMPTY);
  const opened = result?.data.find(row => row.id === openId) ?? null;
  // Lote: las de esta página que esperan validación (en la bandeja «Por validar»).
  const batchRows = useMemo(
    () => (applied.validation === 'por_validar' ? (result?.data ?? []).filter(isAwaitingValidation) : []),
    [result, applied.validation],
  );
  useEffect(() => {
    setSelected(current => pruneSelection(current, batchRows.map(row => row.id)));
  }, [batchRows]);
  const chosen = batchRows.filter(row => selected.has(row.id));
  const performBatch = async (row: SellerReport, decision: BatchDecision, reason: string) => {
    if (decision === 'approve') {
      const block = batchAcceptBlock(row);
      if (block) return { error: block };
      await validateSellerReturnReport(row.id, { decision: 'accepted', ...actorField('performed_by') });
      return undefined;
    }
    await validateSellerReturnReport(row.id, { decision: 'rejected', note: reason, ...actorField('performed_by') });
    return undefined;
  };
  const changeWorker = (workerId: string) => {
    setDraft(current => ({ ...current, workerId }));
    setApplied(current => ({ ...current, workerId }));
    setPage(1);
  };

  const apply = (event: React.FormEvent) => {
    event.preventDefault();
    if (rangeInvalid) return;
    setPage(1);
    setApplied(draft);
  };

  const afterCreated = async (report: SellerReport, detail?: ReturnDetail) => {
    setCreatingFor(null);
    onReturnCreated();
    try {
      await resolveSellerReturnReport(report.id, {
        action: 'atendido',
        note: detail ? `Devolución #${detail.id} creada desde el informe` : undefined,
        sale_return_id: detail?.id,
        ...actorField('performed_by'),
      });
      setNotice(detail ? `Devolución #${detail.id} creada y el informe quedó atendido.` : 'Informe atendido.');
    } catch (cause) {
      setError(`La devolución se creó, pero el informe no se pudo marcar atendido: ${errorMessage(cause)}`);
    }
    refresh();
  };

  return (
    <section aria-label="Informes de vendedores">
      {error && <div className="returns-error" role="alert">{error}</div>}
      {notice && <div className="returns-ok" role="status">{notice}</div>}

      <form className="returns-filters" onSubmit={apply}>
        <div className="returns-field">
          <label htmlFor="sr-status">Validación</label>
          <select id="sr-status" className="form-input" value={draft.validation}
            onChange={e => setDraft({ ...draft, validation: e.target.value as Applied['validation'] })}>
            <option value="">Todas</option>
            {(Object.keys(VALIDATION_LABELS) as ValidationStatus[]).map(code => (
              <option key={code} value={code}>{VALIDATION_LABELS[code]}</option>
            ))}
          </select>
        </div>
        <div className="returns-field">
          <label htmlFor="sr-worker">Vendedor</label>
          <select id="sr-worker" className="form-input" value={draft.workerId}
            onChange={e => setDraft({ ...draft, workerId: e.target.value })}>
            <option value="">Todos</option>
            {(result?.workers ?? []).map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
          </select>
        </div>
        <div className="returns-field">
          <label htmlFor="sr-store">Tienda</label>
          <input id="sr-store" className="form-input" value={draft.store} placeholder="Nombre de la tienda"
            onChange={e => setDraft({ ...draft, store: e.target.value })} />
        </div>
        <div className="returns-field">
          <label htmlFor="sr-kind">Tipo</label>
          <select id="sr-kind" className="form-input" value={draft.kind}
            onChange={e => setDraft({ ...draft, kind: e.target.value as Applied['kind'] })}>
            <option value="">Todos</option>
            {(Object.keys(KIND_LABELS) as SellerReportKind[]).map(code => (
              <option key={code} value={code}>{KIND_LABELS[code]}</option>
            ))}
          </select>
        </div>
        <div className="returns-field">
          <label htmlFor="sr-link">Venta</label>
          <select id="sr-link" className="form-input" value={draft.saleLink}
            onChange={e => setDraft({ ...draft, saleLink: e.target.value as Applied['saleLink'] })}>
            <option value="">Todas</option>
            {(Object.keys(SALE_LINK_LABELS) as SaleLink[]).map(code => (
              <option key={code} value={code}>{SALE_LINK_LABELS[code]}</option>
            ))}
          </select>
        </div>
        <div className="returns-field">
          <label htmlFor="sr-product">Producto</label>
          <input id="sr-product" className="form-input" value={draft.product} placeholder="Nombre del producto"
            onChange={e => setDraft({ ...draft, product: e.target.value })} />
        </div>
        <div className="returns-field">
          <label htmlFor="sr-from">Desde</label>
          <input id="sr-from" type="date" className="form-input" value={draft.dateFrom}
            onChange={e => setDraft({ ...draft, dateFrom: e.target.value })} />
        </div>
        <div className="returns-field">
          <label htmlFor="sr-to">Hasta</label>
          <input id="sr-to" type="date" className="form-input" value={draft.dateTo}
            onChange={e => setDraft({ ...draft, dateTo: e.target.value })} />
        </div>
        <div className="returns-filter-actions">
          <button type="submit" className="btn btn-primary" disabled={rangeInvalid}>Filtrar</button>
          <button type="button" className="btn"
            onClick={() => { setDraft(EMPTY); setApplied(EMPTY); setPage(1); }}>Limpiar</button>
        </div>
        {rangeInvalid && (
          <span className="returns-error-inline">La fecha inicial no puede ser posterior a la final.</span>
        )}
      </form>

      {batchRows.length > 0 && (
        <BatchBar
          words={{
            one: 'devolución', many: 'devoluciones',
            approvedOne: 'devolución aceptada', approvedMany: 'devoluciones aceptadas',
            rejectedOne: 'devolución rechazada', rejectedMany: 'devoluciones rechazadas',
          }}
          approveLabel="Aprobar seleccionadas"
          rejectLabel="Rechazar seleccionadas"
          rejectNeedsReason
          confirmNote="Aprobar acepta las unidades tal como las declaró el vendedor y repone el inventario. Las que necesitan revisión (venta sin vincular, producto inexistente o que exceden lo vendido) no se aceptan en lote: quedarán como fallidas y las revisas una por una."
          visible={batchRows.length}
          workers={result?.workers ?? []}
          workerId={applied.workerId}
          onWorker={changeWorker}
          onSelectAll={() => setSelected(new Set(batchRows.map(row => row.id)))}
          onClear={() => setSelected(new Set())}
          items={chosen}
          labelOf={row => `${row.worker_name} · ${row.store_name} · ${row.report_date}`}
          perform={performBatch}
          onFinished={() => refresh()}
        />
      )}

      <div className="returns-card">
        {loading && !result ? (
          <Skeleton rows={5} label="Cargando informes de vendedores…" />
        ) : result && result.data.length === 0 ? (
          <EmptyState
            icon="📝"
            title={hasFilters ? 'Ninguna devolución cumple esos filtros' : 'No hay devoluciones por validar'}
            text={hasFilters
              ? 'Prueba con otra validación, vendedor o rango de fechas.'
              : 'Las devoluciones que declara el vendedor llegan con su jornada y esperan aquí tu validación.'}
          />
        ) : (
          result && (
            <>
              <table className="returns-table returns-list">
                <thead>
                  <tr>
                    {batchRows.length > 0 && <th><span className="batch-select">Lote</span></th>}
                    <th>Fecha</th><th>Vendedor</th><th>Tienda</th><th>Tipo</th><th>Motivo</th><th>Venta</th>
                    <th className="num">Declaradas</th><th className="num">Aceptadas</th><th>Validación</th>
                  </tr>
                </thead>
                <tbody>
                  {result.data.map(row => (
                    <tr key={row.id} className="returns-row" tabIndex={0}
                      onClick={() => setOpenId(row.id)}
                      onKeyDown={e => { if (e.key === 'Enter' && e.target === e.currentTarget) setOpenId(row.id); }}>
                      {batchRows.length > 0 && (
                        <td onClick={e => e.stopPropagation()}>
                          {isAwaitingValidation(row) && (
                            <input
                              type="checkbox"
                              aria-label={`Elegir para el lote: ${row.worker_name}, ${row.store_name}`}
                              checked={selected.has(row.id)}
                              onChange={() => setSelected(current => toggleSelection(current, row.id))}
                            />
                          )}
                        </td>
                      )}
                      <td>{row.report_date}</td>
                      <td>{row.worker_name}</td>
                      <td>{row.store_name}</td>
                      <td>{KIND_LABELS[row.kind] ?? row.kind}</td>
                      <td>{sellerReasonLabel(row.reason_code)}</td>
                      <td>
                        {saleLabel(row)}
                        {row.sale_link !== 'linked' && (
                          <span className={`seller-reports-link seller-reports-link--${row.sale_link}`}>
                            {' '}· {SALE_LINK_LABELS[row.sale_link]}
                          </span>
                        )}
                      </td>
                      <td className="num">{totalUnits(row)}</td>
                      <td className="num">{row.validation_status === 'por_validar' || row.validation_status === 'legacy' ? '—' : acceptedUnits(row)}</td>
                      <td>
                        <span className={`seller-reports-status seller-reports-status--${row.validation_status}`}>
                          {VALIDATION_LABELS[row.validation_status]}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="returns-pagination">
                <button type="button" className="btn" disabled={page <= 1 || loading}
                  onClick={() => setPage(page - 1)}>Anterior</button>
                <span>Página {result.page} de {Math.max(result.total_pages, 1)} · {result.total} en total</span>
                <button type="button" className="btn" disabled={page >= result.total_pages || loading}
                  onClick={() => setPage(page + 1)}>Siguiente</button>
              </div>
            </>
          )
        )}
      </div>

      <ReadError state={rejectedRead.state} label="los informes rechazados al importar" onRetry={rejectedRead.retry} />
      {rejected.length > 0 && (
        <details className="seller-reports-rejected">
          <summary>{rejected.length} informe(s) rechazados al importar</summary>
          <button type="button" onClick={() => { dismissRows('rejected-returns', rejected); setReload(value => value + 1); }}>Entendido, ya los atendí</button>
          <p className="returns-muted">
            No pasaron la validación; la jornada sí se importó. Pide al vendedor que los levante de nuevo.
          </p>
          <table className="returns-table">
            <thead><tr><th>Recibido</th><th>Vendedor</th><th>Motivo del rechazo</th></tr></thead>
            <tbody>
              {rejected.map(item => (
                <tr key={item.id}>
                  <td>{localDay(item.received_at)}</td>
                  <td>{item.worker_name}</td>
                  <td>{item.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}

      {opened && !creatingFor && (
        <ReportDetailModal
          report={opened}
          onClose={() => setOpenId(null)}
          onCreateReturn={() => setCreatingFor(opened)}
          onResolved={message => { setOpenId(null); setNotice(message); refresh(); }}
        />
      )}
      {creatingFor && (
        <NewReturnModal
          suggestion={buildSuggestion(creatingFor)}
          onClose={() => setCreatingFor(null)}
          onCreated={detail => void afterCreated(creatingFor, detail)}
        />
      )}
    </section>
  );
}

interface DetailProps {
  report: SellerReport;
  onClose: () => void;
  onCreateReturn: () => void;
  onResolved: (message: string) => void;
}

/** Etiqueta de un botón mientras su acción corre: spinner + texto de progreso. */
function Working({ active, label, children }: { active: boolean; label: string; children: React.ReactNode }) {
  return active ? <><ActionSpinner /> <span>{label}</span></> : <>{children}</>;
}

function ReportDetailModal({ report, onClose, onCreateReturn, onResolved }: DetailProps) {
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  // Qué acción corre (para su «Haciendo…») y el error, que se ve DENTRO del modal (la página queda detrás).
  const [doing, setDoing] = useState<'money' | 'accept' | 'reject' | 'unlink' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const [withoutSale, setWithoutSale] = useState(false);
  const [linking, setLinking] = useState(false);
  const pending = report.status === 'pendiente' && report.validation_status === 'por_validar';
  const [qty, setQty] = useState<Record<number, string>>(() =>
    Object.fromEntries(report.items.map(item => [item.id ?? 0, String(item.quantity)])));

  // Dañado o vencido: se acepta pero no vuelve al inventario.
  const [discard, setDiscard] = useState<Record<number, boolean>>({});

  const entered = report.items.map(item => {
    const value = Number(qty[item.id ?? 0]);
    return { item, value, valid: Number.isInteger(value) && value >= 0 && value <= item.quantity };
  });
  const allValid = entered.every(line => line.valid);
  const changed = entered.some(line => line.value !== line.item.quantity);
  const total = entered.reduce((sum, line) => sum + (line.valid ? line.value : 0), 0);
  const restock = entered.reduce((sum, line) => sum + (line.valid && !discard[line.item.id ?? 0] ? line.value : 0), 0);
  const discarding = entered.some(line => discard[line.item.id ?? 0] && line.value > 0);
  const blockedByUnknown = entered.some(line => line.valid && line.value > 0 && line.item.variant_id == null);
  const decision: 'accepted' | 'adjusted' = changed ? 'adjusted' : 'accepted';
  // Declaró una venta que no está vinculada: hay que vincularla o confirmar «Aceptar sin venta».
  const confirmNeeded = pending && needsSaleConfirmation(report);
  const unconfirmed = confirmNeeded && !(withoutSale && note.trim());

  const run = async (kind: NonNullable<typeof doing>, action: () => Promise<unknown>, message: string | (() => string)) => {
    if (inFlight.current) return; // un segundo clic no duplica la acción
    inFlight.current = true;
    setSaving(true);
    setDoing(kind);
    setError(null);
    try {
      await action();
      onResolved(typeof message === 'string' ? message : message());
    } catch (cause) {
      setError(errorMessage(cause));
      playSound('error');
      setSaving(false);
      setDoing(null);
    } finally {
      inFlight.current = false;
    }
  };

  const accept = () => run('accept', () => validateSellerReturnReport(report.id, {
    decision,
    items: decision === 'adjusted' || discarding
      ? entered.map(line => ({
        item_id: line.item.id ?? 0, accepted_qty: line.value,
        ...(discard[line.item.id ?? 0] ? { discard: true } : {}),
      }))
      : undefined,
    note: note.trim() || undefined,
    accept_without_sale: confirmNeeded && withoutSale ? true : undefined,
    ...actorField('performed_by'),
  }), decision === 'adjusted'
    ? `Devolución ajustada: ${restock} unidades volvieron al inventario.`
    : `Devolución aceptada: ${restock} unidades volvieron al inventario.`);

  const reject = () => run('reject', () => validateSellerReturnReport(report.id, {
    decision: 'rejected', note: note.trim(), ...actorField('performed_by'),
  }), 'Devolución rechazada: el inventario no cambió.');

  const moneyReturn = () => {
    let detail: ReturnDetail | undefined;
    return run(
      'money',
      async () => { detail = await returnMoneyForSellerReport(report.id, actorField('performed_by')); },
      () => {
        const off = detail?.credit_applied ?? 0;
        // Venta fiada: entregar todo en efectivo además de bajar la deuda sería pagar dos veces.
        return detail && off > 0
          ? `Venta fiada: se descontaron ${formatMoney(off)} de la deuda. Dinero a devolver al cliente: ${formatMoney(detail.total_value - off)}.`
          : 'Devolución de dinero registrada. El stock ya había vuelto al validar: no se repuso otra vez.';
      },
    );
  };
  const unlink = () => run(
    'unlink',
    () => unlinkSellerReturnReport(report.id, actorField('performed_by').performed_by),
    'El informe quedó «sin venta».',
  );

  return (
    <Modal title={`${KIND_LABELS[report.kind] ?? 'Devolución'} de ${report.worker_name}`} onClose={onClose} width={720}>
      <div className="seller-reports-detail">
        <p className="returns-muted">
          {report.store_name} · {report.report_date} ·{' '}
          <span className={`seller-reports-status seller-reports-status--${report.validation_status}`}>
            {VALIDATION_LABELS[report.validation_status]}
          </span>
        </p>
        <p><strong>Motivo:</strong> {sellerReasonLabel(report.reason_code)}</p>
        <p data-testid="sale-attribution">
          <strong>Venta:</strong> {saleLabel(report)}
          {report.sale_link === 'linked'
            ? <> · <span className="seller-reports-link seller-reports-link--linked">
                {report.linked_by ? `vinculada a mano por ${report.linked_by}` : 'vinculada'}
              </span></>
            : <> · <span className={`seller-reports-link seller-reports-link--${report.sale_link}`}>
                {report.sale_link === 'none' && report.sale_local_id == null
                  ? 'sin venta registrada'
                  : SALE_LINK_LABELS[report.sale_link].toLowerCase()}
              </span></>}
          {report.sale_total != null && report.sale_link !== 'linked' && ` · total declarado ${formatMoney(report.sale_total)}`}
        </p>
        {report.sale_link === 'mismatch' && (
          <p className="returns-error-inline">
            La venta que declaró el celular no coincide con la del PC (otro cliente, hora o total):
            no suma a lo ya devuelto hasta que la vincules a mano.
          </p>
        )}
        {report.note && <p><strong>Nota del vendedor:</strong> {report.note}</p>}
        <table className="returns-table">
          <thead>
            <tr>
              <th>Producto</th><th className="num">Declaradas</th>
              {report.sale_link === 'linked' && <th className="num">Vendidas</th>}
              <th className="num">{pending ? 'Aceptar' : 'Aceptadas'}</th>
            </tr>
          </thead>
          <tbody>
            {entered.map(({ item, valid }, index) => (
              <tr key={`${item.name}-${index}`}>
                <td>
                  {item.variant_name ?? item.name}
                  {item.variant_id == null && (
                    <span className="returns-error-inline"> · no existe en el inventario</span>
                  )}
                </td>
                <td className="num">{item.quantity}</td>
                {report.sale_link === 'linked' && (
                  <td className="num">
                    {item.sold_qty == null ? '—' : item.sold_qty}
                    {item.sold_qty === 0 && <span className="returns-error-inline"> · no figura en la venta</span>}
                  </td>
                )}
                <td className="num">
                  {pending ? (
                    <input type="number" min={0} max={item.quantity} className="form-input"
                      style={{ width: 80 }} aria-label={`Unidades a aceptar de ${item.name}`}
                      aria-invalid={!valid} value={qty[item.id ?? 0]}
                      onChange={e => setQty({ ...qty, [item.id ?? 0]: e.target.value })} />
                  ) : (item.accepted_qty ?? '—')}
                  {pending && (
                    <label className="returns-muted" style={{ display: 'block' }}>
                      <input type="checkbox" checked={discard[item.id ?? 0] ?? false}
                        aria-label={`Dañado o vencido: ${item.name}`}
                        onChange={e => setDiscard({ ...discard, [item.id ?? 0]: e.target.checked })} />
                      {' '}Dañado
                    </label>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!pending && (
          <p className="returns-muted">
            {VALIDATION_LABELS[report.validation_status]} por {report.validated_by ?? report.handled_by ?? '—'}
            {(report.validated_at ?? report.handled_at) ? ` el ${localDay(report.validated_at ?? report.handled_at ?? '')}` : ''}
            {report.validation_note ?? report.handled_note ? ` · ${report.validation_note ?? report.handled_note}` : ''}
            {report.stock_applied ? ' · El stock volvió al inventario' : ''}
            {report.sale_return_id ? ` · Devolución #${report.sale_return_id}` : ''}
          </p>
        )}
        {canReturnMoney(report) && (
          <div className="seller-reports-actions">
            <button type="button" className="btn btn-primary" disabled={saving} aria-busy={doing === 'money'}
              onClick={() => void moneyReturn()}>
              <Working active={doing === 'money'} label="Registrando…">Registrar devolución de dinero</Working>
            </button>
            <span className="returns-muted">
              Devuelve el dinero de lo aceptado; el stock ya volvió al validar y no se repone otra vez. Si la venta fue
              fiada, con este botón baja la deuda: hasta entonces la tienda sigue debiendo todo.
            </span>
          </div>
        )}
        {pending && (
          <>
            <p className="returns-muted">
              El stock solo vuelve al inventario cuando validas. Con cantidades menores a las declaradas,
              la devolución se ajusta y debes escribir el motivo.
            </p>
            <div className="returns-field">
              <label htmlFor="sr-note">Nota (obligatoria para rechazar o ajustar)</label>
              <textarea id="sr-note" className="form-input" rows={2} maxLength={500} value={note}
                onChange={e => setNote(e.target.value)} />
            </div>
            {confirmNeeded && (
              <label className="seller-reports-confirm">
                <input type="checkbox" checked={withoutSale} onChange={e => setWithoutSale(e.target.checked)} />
                {' '}Aceptar sin venta (escribe la nota): la venta declarada no está vinculada
              </label>
            )}
            {blockedByUnknown && (
              <p className="returns-error-inline">
                Hay productos que no existen en el inventario: pon su cantidad en 0 o créalos antes de validar.
              </p>
            )}
            <div className="seller-reports-actions">
              <button type="button" className="btn btn-primary"
                disabled={saving || !allValid || total === 0 || blockedByUnknown || (changed && !note.trim()) || unconfirmed}
                aria-busy={doing === 'accept'} onClick={() => void accept()}>
                <Working active={doing === 'accept'} label={changed ? 'Ajustando…' : 'Aceptando…'}>
                  {changed ? `Ajustar y reponer ${restock} unidades` : `Aceptar y reponer ${restock} unidades`}
                </Working>
              </button>
              <button type="button" className="btn" disabled={saving || !note.trim()} aria-busy={doing === 'reject'}
                onClick={() => void reject()}>
                <Working active={doing === 'reject'} label="Rechazando…">Rechazar</Working>
              </button>
              <button type="button" className="btn" disabled={saving} onClick={() => setLinking(true)}>
                Vincular a venta…
              </button>
              {report.sale_link !== 'none' && (
                <button type="button" className="btn" disabled={saving} aria-busy={doing === 'unlink'}
                  onClick={() => void unlink()}>
                  <Working active={doing === 'unlink'} label="Guardando…">Dejar sin venta</Working>
                </button>
              )}
              <button type="button" className="btn" disabled={saving} onClick={onCreateReturn}>
                Crear devolución desde este informe
              </button>
            </div>
          </>
        )}
        {error && <div className="returns-error" role="alert">{error}</div>}
      </div>
      {linking && (
        <LinkSaleModal
          report={report}
          onClose={() => setLinking(false)}
          onLinked={message => { setLinking(false); onResolved(message); }}
        />
      )}
    </Modal>
  );
}

interface LinkProps {
  report: SellerReport;
  onClose: () => void;
  onLinked: (message: string) => void;
}

/** Busca entre las ventas del mismo vendedor y vincula el informe a la elegida. */
function LinkSaleModal({ report, onClose, onLinked }: LinkProps) {
  const [text, setText] = useState('');
  const [sales, setSales] = useState<CandidateSale[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [linkingId, setLinkingId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);

  const search = useCallback(() => {
    searchSalesForReturnReport(report.id, text)
      .then(setSales)
      .catch(cause => { setError(errorMessage(cause)); setSales([]); });
  }, [report.id, text]);

  useEffect(() => { search(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const link = async (sale: CandidateSale) => {
    if (inFlight.current) return; // un segundo clic no duplica el vínculo
    inFlight.current = true;
    setBusy(true);
    setLinkingId(sale.id);
    setError(null);
    try {
      await linkSellerReturnReport(report.id, sale.id, actorField('performed_by').performed_by);
      onLinked(`Informe vinculado a la venta ${sale.invoice ?? `#${sale.id}`}.`);
    } catch (cause) {
      setError(errorMessage(cause));
      playSound('error');
      setBusy(false);
      setLinkingId(null);
    } finally {
      inFlight.current = false;
    }
  };

  return (
    <Modal title="Vincular a una venta" onClose={onClose} width={680}>
      <form className="returns-filters" onSubmit={e => { e.preventDefault(); search(); }}>
        <div className="returns-field">
          <label htmlFor="ls-text">Factura o tienda</label>
          <input id="ls-text" className="form-input" value={text} onChange={e => setText(e.target.value)} />
        </div>
        <div className="returns-filter-actions">
          <button type="submit" className="btn">Buscar</button>
        </div>
      </form>
      {error && <div className="returns-error" role="alert">{error}</div>}
      <p className="returns-muted">
        Ventas de {report.worker_name} de los 60 días anteriores al informe. Las de la misma tienda salen primero.
      </p>
      {sales === null ? (
        <Skeleton rows={3} label="Buscando ventas…" />
      ) : sales.length === 0 ? (
        <p className="returns-muted">No hay ventas que coincidan.</p>
      ) : (
        <table className="returns-table">
          <thead><tr><th>Factura</th><th>Fecha</th><th>Tienda</th><th className="num">Total</th><th /></tr></thead>
          <tbody>
            {sales.map(sale => (
              <tr key={sale.id}>
                <td>{sale.invoice ?? `#${sale.id}`}</td>
                <td>{localDay(sale.created_at)}</td>
                <td>{sale.customer_name ?? '—'}{sale.same_customer ? ' ✓' : ''}</td>
                <td className="num">{formatMoney(sale.total)}</td>
                <td><button type="button" className="btn" disabled={busy} aria-busy={linkingId === sale.id}
                  onClick={() => void link(sale)}>
                  <Working active={linkingId === sale.id} label="Vinculando…">Vincular</Working>
                </button></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Modal>
  );
}
