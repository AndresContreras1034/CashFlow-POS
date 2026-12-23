import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useBandejaShortcuts } from '../../hooks/useBandejaShortcuts';
import { BandejaHelp } from '../ui/BandejaHelp';
import { BANDEJA_SHORTCUT_HELP } from '../../utils/bandejaShortcuts';
import { decideSaleEdit, listSaleEdits } from '../../services/saleEdits.service';
import type { SaleEdit, SaleEditFilterStatus } from '../../types/saleEdits';
import { errorMessage } from '../../utils/audit';
import { formatMoney } from '../../utils/format';
import { actorField } from '../../utils/preferences';
import { decidedLabel, isOpen, lineChangeText, REASON_LABELS, STATUS_LABELS } from '../../utils/saleEdits';
import { EmptyState } from '../ui/EmptyState';
import { ActionButton } from '../ui/ActionButton';
import { Skeleton } from '../ui/Skeleton';
import { BatchBar, type BatchDecision } from '../ui/BatchBar';
import {
  filterByWorker, pruneSelection, toggleSelection, workerOptions,
} from '../../utils/batch';
import './SaleEditsPanel.css';

const FILTERS: { value: SaleEditFilterStatus; label: string }[] = [
  { value: 'open', label: 'En revisión' },
  { value: 'rejected', label: 'Rechazadas' },
  { value: 'applied', label: 'Aplicadas' },
  { value: 'all', label: 'Todas' },
];

const MONEY_FIELDS: [keyof NonNullable<SaleEdit['changes_json']>['fields'], string][] = [
  ['total', 'Total'], ['discount', 'Descuento'], ['paid', 'Pagado'], ['credit', 'Fiado'],
];

const when = (iso: string) => new Intl.DateTimeFormat('es-CO', {
  dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Bogota',
}).format(new Date(iso));

/** Una edición: qué cambió (antes → ahora), por qué, y quién decidió. */
export function SaleEditCard({ edit, onDecide, checked, onToggle }: {
  edit: SaleEdit;
  onDecide?: (edit: SaleEdit, decision: 'apply' | 'reject', note: string) => Promise<string>;
  /** Selección para el lote: solo las que están «en revisión» se pueden marcar. */
  checked?: boolean;
  onToggle?: (edit: SaleEdit) => void;
}) {
  const [note, setNote] = useState('');
  const changes = edit.changes_json;
  const open = isOpen(edit);
  return (
    <li className={`sale-edit sale-edit--${edit.status}`} data-status={edit.status} data-bandeja-item>
      <header className="sale-edit__head">
        <div>
          {onToggle && edit.status === 'en_revision' && (
            <label className="batch-select">
              <input type="checkbox" checked={checked === true} onChange={() => onToggle(edit)} />
              Elegir para el lote
            </label>
          )}
          <strong>
            {edit.sale_invoice ?? `Venta #${edit.source_local_id}`}
            {edit.store_name ? ` · ${edit.store_name}` : ''}
          </strong>
          <small>
            {edit.worker_name ?? edit.worker_id ?? 'Vendedor'} · revisión {edit.revision} · {when(edit.edited_at)}
          </small>
        </div>
        <span className={`sale-edit__badge sale-edit__badge--${edit.status}`}>
          {edit.folded ? 'Editada' : STATUS_LABELS[edit.status]}
        </span>
      </header>

      <p className="sale-edit__reason">
        <strong>{REASON_LABELS[edit.reason_code]}</strong>
        {edit.note ? ` — «${edit.note}»` : ''}
      </p>
      {edit.status_note && <p className="sale-edit__status-note">{edit.status_note}</p>}
      {edit.period_closed && (edit.status === 'applied' || open) && (
        <p className="sale-edit__status-note sale-edit__status-note--warn">
          {edit.status === 'applied'
            ? 'El período del vendedor ya estaba liquidado: esa liquidación no cambia. La diferencia entró como «ajuste por edición» en la primera liquidación que se cierre después.'
            : 'El período del vendedor ya está liquidado. Si la aplicas, esa liquidación no cambia: la diferencia entra como «ajuste por edición» en la primera liquidación que se cierre después.'}
        </p>
      )}

      {changes && changes.items.length > 0 && (
        <table className="sale-edit__table">
          <caption>Antes → ahora</caption>
          <thead><tr><th>Producto</th><th>Antes</th><th>Ahora</th><th>Cambio</th></tr></thead>
          <tbody>
            {changes.items.map(item => (
              <tr key={`${item.barcode}-${item.kind}`}>
                <td>{item.name || item.barcode}</td>
                <td>{item.before ? `${item.before.quantity} uds` : '—'}</td>
                <td>{item.after ? `${item.after.quantity} uds` : '—'}</td>
                <td>{lineChangeText(item)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {changes && (
        <dl className="sale-edit__fields">
          {MONEY_FIELDS.map(([key, label]) => {
            const change = changes.fields[key];
            return change ? (
              <div key={key}>
                <dt>{label}</dt>
                <dd>{formatMoney(Number(change.before))} → <strong>{formatMoney(Number(change.after))}</strong></dd>
              </div>
            ) : null;
          })}
          {changes.fields.notes && (
            <div><dt>Notas</dt><dd>{String(changes.fields.notes.before ?? '—')} → <strong>{String(changes.fields.notes.after ?? '—')}</strong></dd></div>
          )}
        </dl>
      )}
      {edit.stock_delta && edit.stock_delta.length > 0 && (
        <p className="sale-edit__meta">
          Stock: {edit.stock_delta.map(item => `${item.name || item.barcode} ${item.delta > 0 ? '−' : '+'}${Math.abs(item.delta)}`).join(', ')}
        </p>
      )}
      {!edit.folded && (
        <p className="sale-edit__meta">
          Diferencia de venta: <strong>{formatMoney(edit.base_delta)}</strong>
          {edit.estimated_commission_delta !== 0 && <> · comisión estimada {formatMoney(edit.estimated_commission_delta)}</>}
        </p>
      )}
      <p className="sale-edit__meta">
        {decidedLabel(edit)}{edit.decided_at ? ` · ${when(edit.decided_at)}` : ''}
      </p>

      {open && onDecide && (
        <div className="sale-edit__actions">
          <label>
            <span>Motivo (obligatorio para rechazar)</span>
            <textarea
              value={note}
              maxLength={300}
              rows={2}
              onChange={event => setNote(event.target.value)}
            />
          </label>
          <div className="sale-edit__buttons">
            <ActionButton
              className="workers-button workers-button--primary"
              action={() => onDecide(edit, 'apply', note)}
              data-bandeja-action="apply"
              pendingLabel="Aplicando…"
              errorPrefix="No se pudo aplicar"
              disabled={edit.status === 'orphan'}
              title={edit.status === 'orphan' ? 'La venta aún no llega al PC' : undefined}
            >
              Aplicar
            </ActionButton>
            <ActionButton
              className="workers-button"
              action={() => onDecide(edit, 'reject', note)}
              data-bandeja-action="reject"
              pendingLabel="Rechazando…"
              errorPrefix="No se pudo rechazar"
              disabled={note.trim().length === 0}
            >
              Rechazar
            </ActionButton>
          </div>
        </div>
      )}
    </li>
  );
}

/** Lista pura (sin carga) para poder probarla. */
export function SaleEditsView({ edits, filter, onFilter, onDecide, batch, selectedIds, onToggle }: {
  edits: SaleEdit[];
  filter: SaleEditFilterStatus;
  onFilter: (filter: SaleEditFilterStatus) => void;
  onDecide?: (edit: SaleEdit, decision: 'apply' | 'reject', note: string) => Promise<string>;
  /** Barra de acciones en lote (solo con el filtro «En revisión»). */
  batch?: ReactNode;
  selectedIds?: ReadonlySet<number>;
  onToggle?: (edit: SaleEdit) => void;
}) {
  const listRef = useRef<HTMLElement>(null);
  useBandejaShortcuts(listRef, onDecide !== undefined);
  return (
    <section className="sale-edits" aria-label="Ediciones de ventas" ref={listRef}>
      <header className="sale-edits__head">
        <div>
          <h2>Ediciones de ventas</h2>
          <p>Cambios que los vendedores hicieron a ventas ya enviadas. Lo que no se aplica solo espera aquí tu decisión.</p>
        </div>
        <div className="sale-edits__filters" role="group" aria-label="Filtrar ediciones">
          {FILTERS.map(item => (
            <button
              key={item.value}
              type="button"
              className={filter === item.value ? 'workers-section-tab workers-section-tab--active' : 'workers-section-tab'}
              aria-pressed={filter === item.value}
              onClick={() => onFilter(item.value)}
            >
              {item.label}
            </button>
          ))}
        </div>
      </header>
      {batch}
      {onDecide && edits.some(isOpen) && <BandejaHelp text={BANDEJA_SHORTCUT_HELP} applyLabel="aplica" rejectLabel="rechaza" />}
      {edits.length === 0 ? (
        <EmptyState
          title={filter === 'open' ? 'Nada esperando decisión' : 'Sin ediciones'}
          text="Cuando un vendedor edite una venta ya enviada y no se pueda aplicar sola (por ejemplo, el período ya está liquidado), aparecerá aquí."
        />
      ) : (
        <ul className="sale-edits__list">
          {edits.map(edit => (
            <SaleEditCard key={edit.id} edit={edit} onDecide={onDecide} onToggle={onToggle} checked={selectedIds?.has(edit.id)} />
          ))}
        </ul>
      )}
    </section>
  );
}

export function SaleEditsPanel({ onOpenChange }: { onOpenChange?: (open: number) => void }) {
  const [filter, setFilter] = useState<SaleEditFilterStatus>('open');
  const [edits, setEdits] = useState<SaleEdit[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [workerId, setWorkerId] = useState('');
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set());

  const load = useCallback(async (status: SaleEditFilterStatus) => {
    try {
      setEdits(await listSaleEdits({ status }));
      setError(null);
      if (status === 'open') onOpenChange?.((await listSaleEdits({ status: 'open' })).length);
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }, [onOpenChange]);
  useEffect(() => { void load(filter); }, [filter, load]);

  const decide = async (edit: SaleEdit, decision: 'apply' | 'reject', note: string): Promise<string> => {
    const done = await decideSaleEdit(edit.id, { decision, note: note.trim() || undefined, ...actorField('performed_by') });
    await load(filter);
    return done.status === 'applied'
      ? 'Edición aplicada'
      : done.status === 'rejected' ? 'Edición rechazada' : `Quedó ${STATUS_LABELS[done.status].toLowerCase()}`;
  };

  // Lote: solo las «en revisión» (las huérfanas esperan a que llegue su venta y no se pueden aplicar).
  const visible = useMemo(
    () => filterByWorker(edits ?? [], workerId, edit => edit.worker_id),
    [edits, workerId],
  );
  const selectable = useMemo(() => visible.filter(edit => edit.status === 'en_revision'), [visible]);
  const workers = useMemo(
    () => workerOptions((edits ?? []).filter(edit => edit.status === 'en_revision'), edit => edit.worker_id, edit => edit.worker_name),
    [edits],
  );
  useEffect(() => {
    setSelected(current => pruneSelection(current, selectable.map(edit => edit.id)));
  }, [selectable]);
  const chosen = selectable.filter(edit => selected.has(edit.id));
  const perform = async (edit: SaleEdit, decision: BatchDecision, reason: string) => {
    await decideSaleEdit(edit.id, {
      decision: decision === 'approve' ? 'apply' : 'reject',
      note: reason || undefined,
      ...actorField('performed_by'),
    });
  };

  if (error) return <p className="workers-form-error" role="alert">{error}</p>;
  if (!edits) return <Skeleton />;
  return (
    <SaleEditsView
      edits={filter === 'open' ? visible : edits}
      filter={filter}
      onFilter={setFilter}
      onDecide={decide}
      selectedIds={selected}
      onToggle={filter === 'open' ? edit => setSelected(current => toggleSelection(current, edit.id)) : undefined}
      batch={filter === 'open' && selectable.length > 0 ? (
        <BatchBar
          words={{
            one: 'edición', many: 'ediciones',
            approvedOne: 'edición aplicada', approvedMany: 'ediciones aplicadas',
            rejectedOne: 'edición rechazada', rejectedMany: 'ediciones rechazadas',
          }}
          approveLabel="Aprobar seleccionadas"
          rejectLabel="Rechazar seleccionadas"
          rejectNeedsReason
          confirmNote={chosen.some(edit => edit.period_closed)
            ? `${chosen.filter(edit => edit.period_closed).length} de ellas son de un período ya liquidado: si las apruebas, esa liquidación no cambia y la diferencia entra como «ajuste por edición» en la próxima que se cierre.`
            : undefined}
          visible={selectable.length}
          workers={workers}
          workerId={workerId}
          onWorker={setWorkerId}
          onSelectAll={() => setSelected(new Set(selectable.map(edit => edit.id)))}
          onClear={() => setSelected(new Set())}
          items={chosen}
          labelOf={edit => `${edit.sale_invoice ?? `Venta #${edit.source_local_id}`} · ${edit.worker_name ?? edit.worker_id ?? 'Vendedor'}`}
          perform={perform}
          onFinished={() => load(filter)}
        />
      ) : undefined}
    />
  );
}
