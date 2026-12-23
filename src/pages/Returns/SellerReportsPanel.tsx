import { useCallback, useEffect, useRef, useState } from 'react';
import { EmptyState } from '../../components/ui/EmptyState';
import { Modal } from '../../components/ui/Modal';
import { Skeleton } from '../../components/ui/Skeleton';
import {
  listRejectedSellerReturnReports,
  listSellerReturnReports,
  resolveSellerReturnReport,
  validateSellerReturnReport,
} from '../../services/sellerReports.service';
import type { ReturnDetail } from '../../types/returns';
import type {
  RejectedSellerReport,
  SellerReport,
  SellerReportFilter,
  SellerReportList,
  ValidationStatus,
} from '../../types/sellerReports';
import { errorMessage } from '../../utils/audit';
import { REASON_LABELS } from '../../utils/returns';
import {
  VALIDATION_LABELS,
  acceptedUnits,
  buildSuggestion,
  totalUnits,
} from '../../utils/sellerReports';
import { actorField } from '../../utils/preferences';
import { NewReturnModal } from './NewReturnModal';
import './SellerReports.css';

const PAGE_SIZE = 20;

interface Applied {
  validation: '' | ValidationStatus;
  workerId: string;
  store: string;
  dateFrom: string;
  dateTo: string;
}

const EMPTY: Applied = { validation: 'por_validar', workerId: '', store: '', dateFrom: '', dateTo: '' };

const toFilter = (a: Applied): SellerReportFilter => ({
  validation: a.validation || undefined,
  worker_id: a.workerId || undefined,
  store: a.store.trim() || undefined,
  date_from: a.dateFrom || undefined,
  date_to: a.dateTo || undefined,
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
  const [rejected, setRejected] = useState<RejectedSellerReport[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [openId, setOpenId] = useState<number | null>(null);
  const [creatingFor, setCreatingFor] = useState<SellerReport | null>(null);
  const request = useRef(0);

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
    listRejectedSellerReturnReports().then(setRejected).catch(() => setRejected([]));
  }, [applied, page, reload, onPendingChange]);

  const refresh = useCallback(() => setReload(value => value + 1), []);
  const rangeInvalid = !!draft.dateFrom && !!draft.dateTo && draft.dateFrom > draft.dateTo;
  const hasFilters = JSON.stringify(applied) !== JSON.stringify(EMPTY);
  const opened = result?.data.find(row => row.id === openId) ?? null;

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
                    <th>Fecha</th><th>Vendedor</th><th>Tienda</th><th>Motivo</th>
                    <th className="num">Declaradas</th><th className="num">Aceptadas</th><th>Validación</th>
                  </tr>
                </thead>
                <tbody>
                  {result.data.map(row => (
                    <tr key={row.id} className="returns-row" tabIndex={0}
                      onClick={() => setOpenId(row.id)}
                      onKeyDown={e => { if (e.key === 'Enter') setOpenId(row.id); }}>
                      <td>{row.report_date}</td>
                      <td>{row.worker_name}</td>
                      <td>{row.store_name}</td>
                      <td>{REASON_LABELS[row.reason_code]}</td>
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

      {rejected.length > 0 && (
        <details className="seller-reports-rejected">
          <summary>{rejected.length} informe(s) rechazados al importar</summary>
          <p className="returns-muted">
            No pasaron la validación; la jornada sí se importó. Pide al vendedor que los levante de nuevo.
          </p>
          <table className="returns-table">
            <thead><tr><th>Recibido</th><th>Vendedor</th><th>Motivo del rechazo</th></tr></thead>
            <tbody>
              {rejected.map(item => (
                <tr key={item.id}>
                  <td>{item.received_at.slice(0, 10)}</td>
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
          onError={setError}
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
  onError: (message: string) => void;
}

function ReportDetailModal({ report, onClose, onCreateReturn, onResolved, onError }: DetailProps) {
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const pending = report.status === 'pendiente' && report.validation_status === 'por_validar';
  const [qty, setQty] = useState<Record<number, string>>(() =>
    Object.fromEntries(report.items.map(item => [item.id ?? 0, String(item.quantity)])));

  const entered = report.items.map(item => {
    const value = Number(qty[item.id ?? 0]);
    return { item, value, valid: Number.isInteger(value) && value >= 0 && value <= item.quantity };
  });
  const allValid = entered.every(line => line.valid);
  const changed = entered.some(line => line.value !== line.item.quantity);
  const total = entered.reduce((sum, line) => sum + (line.valid ? line.value : 0), 0);
  const blockedByUnknown = entered.some(line => line.valid && line.value > 0 && line.item.variant_id == null);
  const decision: 'accepted' | 'adjusted' = changed ? 'adjusted' : 'accepted';

  const run = async (action: () => Promise<unknown>, message: string) => {
    setSaving(true);
    try {
      await action();
      onResolved(message);
    } catch (cause) {
      onError(errorMessage(cause));
      setSaving(false);
    }
  };

  const accept = () => run(() => validateSellerReturnReport(report.id, {
    decision,
    items: decision === 'adjusted'
      ? entered.map(line => ({ item_id: line.item.id ?? 0, accepted_qty: line.value }))
      : undefined,
    note: note.trim() || undefined,
    ...actorField('performed_by'),
  }), decision === 'adjusted'
    ? `Devolución ajustada: ${total} unidades volvieron al inventario.`
    : `Devolución aceptada: ${total} unidades volvieron al inventario.`);

  const reject = () => run(() => validateSellerReturnReport(report.id, {
    decision: 'rejected', note: note.trim(), ...actorField('performed_by'),
  }), 'Devolución rechazada: el inventario no cambió.');

  return (
    <Modal title={`Devolución de ${report.worker_name}`} onClose={onClose} width={720}>
      <div className="seller-reports-detail">
        <p className="returns-muted">
          {report.store_name} · {report.report_date} ·{' '}
          <span className={`seller-reports-status seller-reports-status--${report.validation_status}`}>
            {VALIDATION_LABELS[report.validation_status]}
          </span>
        </p>
        <p><strong>Motivo:</strong> {REASON_LABELS[report.reason_code]}</p>
        {report.note && <p><strong>Nota del vendedor:</strong> {report.note}</p>}
        <table className="returns-table">
          <thead>
            <tr>
              <th>Producto</th><th className="num">Declaradas</th>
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
                <td className="num">
                  {pending ? (
                    <input type="number" min={0} max={item.quantity} className="form-input"
                      style={{ width: 80 }} aria-label={`Unidades a aceptar de ${item.name}`}
                      aria-invalid={!valid} value={qty[item.id ?? 0]}
                      onChange={e => setQty({ ...qty, [item.id ?? 0]: e.target.value })} />
                  ) : (item.accepted_qty ?? '—')}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!pending && (
          <p className="returns-muted">
            {VALIDATION_LABELS[report.validation_status]} por {report.validated_by ?? report.handled_by ?? '—'}
            {(report.validated_at ?? report.handled_at) ? ` el ${(report.validated_at ?? report.handled_at ?? '').slice(0, 10)}` : ''}
            {report.validation_note ?? report.handled_note ? ` · ${report.validation_note ?? report.handled_note}` : ''}
            {report.stock_applied ? ' · El stock volvió al inventario' : ''}
            {report.sale_return_id ? ` · Devolución #${report.sale_return_id}` : ''}
          </p>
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
            {blockedByUnknown && (
              <p className="returns-error-inline">
                Hay productos que no existen en el inventario: pon su cantidad en 0 o créalos antes de validar.
              </p>
            )}
            <div className="seller-reports-actions">
              <button type="button" className="btn btn-primary"
                disabled={saving || !allValid || total === 0 || blockedByUnknown || (changed && !note.trim())}
                onClick={() => void accept()}>
                {changed ? `Ajustar y reponer ${total} unidades` : `Aceptar y reponer ${total} unidades`}
              </button>
              <button type="button" className="btn" disabled={saving || !note.trim()} onClick={() => void reject()}>
                Rechazar
              </button>
              <button type="button" className="btn" disabled={saving} onClick={onCreateReturn}>
                Crear devolución desde este informe
              </button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
