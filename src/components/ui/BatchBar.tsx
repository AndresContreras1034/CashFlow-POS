import { useState } from 'react';
import { runBatch, summarizeBatch, type BatchProgress, type BatchResult } from '../../utils/batch';
import { ActionSpinner } from './ActionButton';
import './BatchBar.css';

export type BatchDecision = 'approve' | 'reject';

export interface BatchWords {
  /** «ediciones» */
  many: string;
  /** «edición» */
  one: string;
  /** Resultado en plural y singular, p. ej. «aprobada(s)». */
  approvedOne: string; approvedMany: string;
  rejectedOne: string; rejectedMany: string;
}

export type BatchPhase =
  | { kind: 'idle' }
  | { kind: 'confirm'; decision: BatchDecision }
  | { kind: 'running'; decision: BatchDecision; progress: BatchProgress<unknown> | null }
  | { kind: 'summary'; decision: BatchDecision; result: BatchResult<unknown>; labelOf: (item: unknown) => string };

interface ViewProps {
  words: BatchWords;
  approveLabel: string;
  rejectLabel: string;
  /** Rechazar pide un motivo común para todas. */
  rejectNeedsReason: boolean;
  /** Aviso extra en la confirmación (p. ej. «3 son de un período ya liquidado»). */
  confirmNote?: string;
  selected: number;
  visible: number;
  workers: { id: string; name: string }[];
  workerId: string;
  phase: BatchPhase;
  reason: string;
  onWorker: (id: string) => void;
  onSelectAll: () => void;
  onClear: () => void;
  onReason: (value: string) => void;
  onAsk: (decision: BatchDecision) => void;
  onCancel: () => void;
  onConfirm: () => void;
  onDismissSummary: () => void;
}

const count = (n: number, one: string, many: string) => `${n.toLocaleString('es-CO')} ${n === 1 ? one : many}`;

/** Parte visible (se prueba sin Tauri). */
export function BatchBarView(props: ViewProps) {
  const { words, phase, selected, visible } = props;
  const running = phase.kind === 'running';
  const verbOf = (decision: BatchDecision) => (decision === 'approve' ? props.approveLabel : props.rejectLabel).replace(/ seleccionadas$/i, '').toLowerCase();
  return (
    <section className="batch-bar" aria-label={`Acciones en lote de ${words.many}`}>
      <div className="batch-bar__row">
        <label className="batch-bar__field">
          <span>Vendedor</span>
          <select className="form-input" value={props.workerId} disabled={running} onChange={event => props.onWorker(event.target.value)}>
            <option value="">Todos</option>
            {props.workers.map(worker => <option key={worker.id} value={worker.id}>{worker.name}</option>)}
          </select>
        </label>
        <button type="button" className="workers-button" disabled={running || visible === 0} onClick={props.onSelectAll}>
          Seleccionar las {visible.toLocaleString('es-CO')} de la lista
        </button>
        <button type="button" className="workers-button" disabled={running || selected === 0} onClick={props.onClear}>
          Quitar selección
        </button>
        <span className="batch-bar__count" role="status">
          {selected === 0 ? `Ninguna ${words.one} seleccionada` : `${count(selected, `${words.one} seleccionada`, `${words.many} seleccionadas`)}`}
        </span>
      </div>
      {phase.kind === 'idle' && (
        <div className="batch-bar__row">
          <button type="button" className="workers-button workers-button--primary" disabled={selected === 0} onClick={() => props.onAsk('approve')}>
            {props.approveLabel}{selected > 0 ? ` (${selected})` : ''}
          </button>
          <button type="button" className="workers-button" disabled={selected === 0} onClick={() => props.onAsk('reject')}>
            {props.rejectLabel}{selected > 0 ? ` (${selected})` : ''}
          </button>
        </div>
      )}
      {phase.kind === 'confirm' && (
        <div className="batch-bar__confirm" role="alertdialog" aria-label="Confirmar acción en lote">
          <p>
            <strong>Vas a {verbOf(phase.decision)} {count(selected, words.one, words.many)}.</strong>{' '}
            Se hace una por una, igual que si lo hicieras en cada tarjeta, y el sistema aplica sus mismas reglas.
            Si alguna falla, las demás siguen y al final te digo cuáles fallaron.
          </p>
          {props.confirmNote && <p className="batch-bar__note">{props.confirmNote}</p>}
          {phase.decision === 'reject' && props.rejectNeedsReason && (
            <label className="batch-bar__field">
              <span>Motivo para todas (obligatorio)</span>
              <input className="form-input" maxLength={200} autoFocus value={props.reason} onChange={event => props.onReason(event.target.value)} />
            </label>
          )}
          <div className="batch-bar__row">
            <button
              type="button"
              className="workers-button workers-button--primary"
              disabled={phase.decision === 'reject' && props.rejectNeedsReason && !props.reason.trim()}
              onClick={props.onConfirm}
            >
              Sí, {verbOf(phase.decision)} {count(selected, words.one, words.many)}
            </button>
            <button type="button" className="workers-button" onClick={props.onCancel}>Cancelar</button>
          </div>
        </div>
      )}
      {phase.kind === 'running' && (
        <div className="batch-bar__progress" role="status" aria-live="polite">
          <ActionSpinner />
          <span>
            Procesando {Math.min((phase.progress?.finished ?? 0) + 1, phase.progress?.total ?? selected)} de {(phase.progress?.total ?? selected).toLocaleString('es-CO')}…
            {' '}No cierres esta pantalla.
          </span>
          <progress max={phase.progress?.total ?? selected} value={phase.progress?.finished ?? 0} />
        </div>
      )}
      {phase.kind === 'summary' && (
        <div className={`batch-bar__summary${phase.result.failed.length > 0 ? ' batch-bar__summary--warn' : ''}`} role="status" aria-live="polite">
          <p>
            <span aria-hidden="true">{phase.result.failed.length > 0 ? '✕ ' : '✓ '}</span>
            {summarizeBatch(phase.result, phase.decision === 'approve'
              ? { doneOne: words.approvedOne, doneMany: words.approvedMany }
              : { doneOne: words.rejectedOne, doneMany: words.rejectedMany })}
          </p>
          {phase.result.failed.length > 0 && (
            <ul>
              {phase.result.failed.map((failure, index) => (
                <li key={index}><strong>{phase.labelOf(failure.item)}</strong>: {failure.error}</li>
              ))}
            </ul>
          )}
          <button type="button" className="workers-button" onClick={props.onDismissSummary}>Entendido</button>
        </div>
      )}
    </section>
  );
}

interface Props<T> extends Omit<ViewProps, 'phase' | 'reason' | 'onReason' | 'onAsk' | 'onCancel' | 'onConfirm' | 'onDismissSummary' | 'selected'> {
  /** Lo seleccionado, en el orden de la lista. */
  items: T[];
  labelOf: (item: T) => string;
  /** Llama al comando individual de siempre. Lanza, o devuelve `{ error }`, si no se pudo. */
  perform: (item: T, decision: BatchDecision, reason: string) => Promise<void | { error: string }>;
  /** Terminó el lote: recargar la lista (las fallidas siguen ahí). */
  onFinished: (result: BatchResult<T>) => void | Promise<void>;
}

/** Barra de selección múltiple con confirmación, progreso y resumen. */
export function BatchBar<T>({ items, labelOf, perform, onFinished, ...view }: Props<T>) {
  const [phase, setPhase] = useState<BatchPhase>({ kind: 'idle' });
  const [reason, setReason] = useState('');

  const confirm = async () => {
    if (phase.kind !== 'confirm') return;
    const { decision } = phase;
    const snapshot = [...items];
    setPhase({ kind: 'running', decision, progress: null });
    const result = await runBatch(
      snapshot,
      item => perform(item, decision, reason.trim()),
      progress => setPhase({ kind: 'running', decision, progress: progress as BatchProgress<unknown> }),
    );
    setReason('');
    setPhase({ kind: 'summary', decision, result: result as BatchResult<unknown>, labelOf: item => labelOf(item as T) });
    await onFinished(result);
  };

  return (
    <BatchBarView
      {...view}
      selected={items.length}
      phase={phase}
      reason={reason}
      onReason={setReason}
      onAsk={decision => setPhase({ kind: 'confirm', decision })}
      onCancel={() => { setPhase({ kind: 'idle' }); setReason(''); }}
      onConfirm={() => void confirm()}
      onDismissSummary={() => setPhase({ kind: 'idle' })}
    />
  );
}
