import { playFeedback, primeFeedback } from '../../utils/actionFeedback';
import { useState } from 'react';
import { errorMessage } from '../../utils/audit';
import { formatMoney, minorToInput, parseMoneyInput } from '../../utils/format';
import { saveDeliveryResult } from '../../services/mobileApp.service';
import { newReturnId } from '../../utils/returnReports';
import type { AgendaItem } from '../../utils/agenda';
import { rejectedDeliveryText, type DeliveryResultState } from '../../utils/deliveryStates';
import {
  DELIVERY_NOTE_MAX, DELIVERY_REASONS, DELIVERY_REASON_LABEL, validateDelivery,
  type DeliveryReason, type DeliveryResultRecord, type DeliveryStatus,
} from '../../utils/deliveryResults';

/** El resultado que corresponde a esta entrega: entregada vale siempre; «no entregada», solo el día anotado. */
export function resultFor(item: AgendaItem, results: readonly DeliveryResultRecord[]): DeliveryResultRecord | undefined {
  const saleId = item.entry.saleId;
  return results
    .filter(result => result.saleId === saleId && (result.status === 'delivered' || result.entryDay === item.day))
    .sort((a, b) => b.at.localeCompare(a.at))[0];
}

/** Botones del entregador: no vende ni toca inventario; solo anota qué pasó con la entrega. */
export function DeliveryActions({ item, workerId, results, locked, pcStates }: {
  item: AgendaItem; workerId: string; results: readonly DeliveryResultRecord[]; locked: boolean;
  /** Lo que el PC dice de las entregas que no pudo guardar (H-05). */
  pcStates?: Record<string, DeliveryResultState>;
}) {
  const existing = resultFor(item, results);
  const rejection = existing ? pcStates?.[existing.id] : undefined;
  const [mode, setMode] = useState<DeliveryStatus | null>(null);
  const [collected, setCollected] = useState('');
  const [reason, setReason] = useState<DeliveryReason | ''>('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const due = item.entry.amountDue;

  const open = (status: DeliveryStatus) => {
    setError(null);
    setMode(status);
    setCollected(existing?.collected !== undefined ? minorToInput(existing.collected) : '');
    setReason(existing?.reason ?? '');
    setNote(existing?.note ?? '');
  };

  const save = async () => {
    if (!mode) return;
    const amount = collected.trim() === '' ? null : parseMoneyInput(collected);
    if (collected.trim() !== '' && amount === null) { setError('El monto cobrado no es válido.'); return; }
    const draft = { status: mode, reason, note, collected: mode === 'delivered' ? amount : null };
    const problem = validateDelivery(draft);
    if (problem) { setError(problem); return; }
    primeFeedback();
    setBusy(true);
    try {
      const trimmed = note.trim();
      await saveDeliveryResult({
        id: existing && !existing.sentExportId ? existing.id : newReturnId(),
        workerId,
        saleId: item.entry.saleId as string,
        entryDay: item.day,
        status: mode,
        ...(mode === 'not_delivered' && reason ? { reason } : {}),
        ...(trimmed ? { note: trimmed } : {}),
        at: new Date().toISOString(),
        ...(mode === 'delivered' && amount ? { collected: amount } : {}),
        sentExportId: null,
      });
      setMode(null);
      playFeedback('success');
    } catch (cause) {
      setError(errorMessage(cause));
      playFeedback('error');
    } finally {
      setBusy(false);
    }
  };

  if (existing && mode === null) {
    const delivered = existing.status === 'delivered';
    return (
      <div className="agenda-result" role="status">
        <span className={`agenda-badge ${delivered ? 'agenda-badge--done' : 'agenda-badge--warn'}`}>
          {delivered ? 'Entregado' : 'No entregado'}
        </span>
        <small className="informes-num">
          {delivered
            ? existing.collected ? `Cobrado ${formatMoney(existing.collected)}` : 'Sin cobro anotado'
            : `${existing.reason ? DELIVERY_REASON_LABEL[existing.reason] : ''}${existing.note ? ` · ${existing.note}` : ''}`}
        </small>
        {rejection && (
          <small className="informes-message informes-message--error" role="alert">{rejectedDeliveryText(rejection)}</small>
        )}
        {existing.sentExportId && !rejection
          ? <small>Enviado a la oficina</small>
          // Un rechazo del PC no se reenvía solo: al marcarla de nuevo sale un resultado nuevo (otro id) y el viejo queda como estaba.
          : <button type="button" className="informes-btn agenda-btn" onClick={() => open(existing.status)}>{rejection ? 'Marcar de nuevo' : 'Cambiar'}</button>}
      </div>
    );
  }

  if (mode === null) {
    return (
      <div className="agenda-actions">
        <button type="button" className="informes-btn informes-btn--primary agenda-btn" disabled={locked} onClick={() => open('delivered')}>Entregado</button>
        <button type="button" className="informes-btn agenda-btn" disabled={locked} onClick={() => open('not_delivered')}>No entregado</button>
        {locked && <small className="informes-hint">Se podrá marcar ese día.</small>}
      </div>
    );
  }

  return (
    <form className="agenda-form" onSubmit={event => { event.preventDefault(); void save(); }}>
      {mode === 'delivered' ? (
        <label className="informes-field">
          <span>Monto cobrado (opcional)</span>
          <input
            inputMode="decimal" value={collected} onChange={event => setCollected(event.target.value)}
            placeholder={due ? minorToInput(due) : '0'} aria-label="Monto cobrado"
          />
          {due !== undefined && due > 0 && (
            <button type="button" className="informes-link" onClick={() => setCollected(minorToInput(due))}>Cobré el total ({formatMoney(due)})</button>
          )}
        </label>
      ) : (
        <>
          <label className="informes-field">
            <span>Motivo</span>
            <select value={reason} onChange={event => setReason(event.target.value as DeliveryReason | '')}>
              <option value="">Elige un motivo</option>
              {DELIVERY_REASONS.map(value => <option key={value} value={value}>{DELIVERY_REASON_LABEL[value]}</option>)}
            </select>
          </label>
          <label className="informes-field">
            <span>Nota{reason === 'other' ? '' : ' (opcional)'}</span>
            <textarea rows={2} maxLength={DELIVERY_NOTE_MAX} value={note} onChange={event => setNote(event.target.value)} />
          </label>
        </>
      )}
      {error && <p className="informes-message informes-message--error" role="alert">{error}</p>}
      <div className="agenda-actions">
        <button type="submit" className="informes-btn informes-btn--primary agenda-btn" disabled={busy}>{busy ? 'Guardando…' : mode === 'delivered' ? 'Guardar entregado' : 'Guardar no entregado'}</button>
        <button type="button" className="informes-btn agenda-btn" disabled={busy} onClick={() => setMode(null)}>Cancelar</button>
      </div>
    </form>
  );
}
