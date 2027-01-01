import { MoneyInput } from '../ui/MoneyInput';
import { useState } from 'react';
import { ActionButton } from '../ui/ActionButton';
import type { ActionResult } from '../../utils/actionRunner';
import { formatMoney, minorToInput, parseMoneyInput } from '../../utils/format';
import { saveDeliveryResult } from '../../services/mobileApp.service';
import { newReturnId } from '../../utils/returnReports';
import type { AgendaItem } from '../../utils/agenda';
import { rejectedDeliveryText, type DeliveryResultState } from '../../utils/deliveryStates';
import {
  DELIVERY_NOTE_MAX, DELIVERY_REASONS, DELIVERY_REASON_LABEL, resultForEntry, validateDelivery,
  type DeliveryReason, type DeliveryResultRecord, type DeliveryStatus,
} from '../../utils/deliveryResults';
import {
  deliveredMilliOf, formatMilli, missingNote, orderedMilli, parseMilli, partialBlockReason, toPartialItems, validatePartial,
} from '../../utils/deliveryDetail';

/** El resultado que corresponde a esta entrega: entregada vale siempre; «no entregada», solo el día anotado. */
export function resultFor(item: AgendaItem, results: readonly DeliveryResultRecord[]): DeliveryResultRecord | undefined {
  return resultForEntry(item.entry.saleId, item.day, results);
}

/** Lo que se muestra de una entrega parcial ya guardada: «Entregó 2 de 3 renglones…» según los renglones de la agenda. */
function partialSummary(item: AgendaItem, existing: DeliveryResultRecord): string | null {
  if (!existing.partial || !existing.items || !item.entry.items) return null;
  const done = new Map(existing.items.map(line => [line.lineId, deliveredMilliOf(line)]));
  const short = item.entry.items.filter(line => (done.get(line.lineId) ?? 0) < orderedMilli(line)).length;
  return `Parcial: faltan ${short} de ${item.entry.items.length} renglones`;
}

/** Botones del entregador: no vende ni toca inventario; solo anota qué pasó con la entrega. */
export function DeliveryActions({ item, workerId, results, locked, pcStates, detailOn = false }: {
  item: AgendaItem; workerId: string; results: readonly DeliveryResultRecord[]; locked: boolean;
  /** El PC declaró `deliveryDetail`: habilita la entrega parcial. Apagada = pantalla de siempre. */
  detailOn?: boolean;
  /** Lo que el PC dice de las entregas que no pudo guardar (H-05). */
  pcStates?: Record<string, DeliveryResultState>;
}) {
  const existing = resultFor(item, results);
  const rejection = existing ? pcStates?.[existing.id] : undefined;
  const [mode, setMode] = useState<DeliveryStatus | 'partial' | null>(null);
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const partialBlock = partialBlockReason(item.entry, detailOn);
  const lines = item.entry.items ?? [];
  const [collected, setCollected] = useState('');
  const [reason, setReason] = useState<DeliveryReason | ''>('');
  const [note, setNote] = useState('');
  const due = item.entry.amountDue;

  const open = (status: DeliveryStatus | 'partial') => {
    setMode(status);
    // Parcial: cada renglón arranca en lo pedido (o en lo ya anotado si se está corrigiendo).
    const done = new Map((existing?.items ?? []).map(line => [line.lineId, deliveredMilliOf(line)]));
    setAmounts(Object.fromEntries(lines.map(line => [line.lineId, formatMilli(existing?.partial ? done.get(line.lineId) ?? 0 : orderedMilli(line))])));
    setCollected(existing?.collected !== undefined ? minorToInput(existing.collected) : '');
    setReason(existing?.reason ?? '');
    // La nota «Faltó: …» de una entrega parcial se vuelve a generar sola; no se arrastra a otra forma de marcarla.
    setNote(existing?.partial ? '' : existing?.note ?? '');
  };

  const save = async (): Promise<ActionResult> => {
    if (!mode) return { message: 'Elige primero una opción.', failed: true };
    const status: DeliveryStatus = mode === 'partial' ? 'delivered' : mode;
    const amount = collected.trim() === '' ? null : parseMoneyInput(collected);
    if (collected.trim() !== '' && amount === null) return { message: 'El monto cobrado no es válido.', failed: true };
    const draft = { status, reason, note, collected: status === 'delivered' ? amount : null };
    const problem = validateDelivery(draft);
    if (problem) return { message: problem, failed: true };
    let partial: { partial: true; items: ReturnType<typeof toPartialItems>; note: string } | null = null;
    if (mode === 'partial') {
      const block = partialBlockReason(item.entry, detailOn);
      if (block) return { message: block, failed: true };
      const delivered: Record<string, number> = {};
      for (const line of lines) {
        const milli = parseMilli(amounts[line.lineId] ?? '');
        if (milli === null) return { message: `La cantidad de «${line.name}» no es válida.`, failed: true };
        delivered[line.lineId] = milli;
      }
      const wrong = validatePartial(lines, delivered);
      if (wrong) return { message: wrong, failed: true };
      // La nota «Faltó: …» sigue viajando: la entiende hasta un PC viejo y la lee la oficina.
      const own = note.trim();
      const auto = missingNote(lines, delivered);
      const joined = own ? `${auto} · ${own}` : auto;
      partial = {
        partial: true, items: toPartialItems(lines, delivered),
        note: joined.length <= DELIVERY_NOTE_MAX ? joined : `${joined.slice(0, DELIVERY_NOTE_MAX - 1).trimEnd()}…`,
      };
    }
    const trimmed = partial ? partial.note : note.trim();
    await saveDeliveryResult({
      id: existing && !existing.sentExportId ? existing.id : newReturnId(),
      workerId,
      saleId: item.entry.saleId as string,
      ...(item.entry.creditId ? { creditId: item.entry.creditId } : {}),
      entryDay: item.day,
      status,
      ...(status === 'not_delivered' && reason ? { reason } : {}),
      ...(trimmed ? { note: trimmed } : {}),
      at: new Date().toISOString(),
      ...(status === 'delivered' && amount ? { collected: amount } : {}),
      ...(partial ? { partial: partial.partial, items: partial.items } : {}),
      sentExportId: null,
    });
    setMode(null);
    return status === 'delivered' ? (partial ? 'Entrega parcial guardada' : 'Entrega guardada') : 'Resultado guardado';
  };

  if (existing && mode === null) {
    const delivered = existing.status === 'delivered';
    return (
      <div className="agenda-result" role="status">
        <span className={`agenda-badge ${delivered ? 'agenda-badge--done' : 'agenda-badge--warn'}`}>
          {delivered ? (existing.partial ? 'Entrega parcial' : 'Entregado') : 'No entregado'}
        </span>
        {delivered && existing.partial && existing.note && <small>{existing.note}</small>}
        <small className="informes-num">
          {delivered
            ? `${partialSummary(item, existing) ? `${partialSummary(item, existing)} · ` : ''}${existing.collected ? `Cobrado ${formatMoney(existing.collected)}` : 'Sin cobro anotado'}`
            : `${existing.reason ? DELIVERY_REASON_LABEL[existing.reason] : ''}${existing.note ? ` · ${existing.note}` : ''}`}
        </small>
        {rejection && (
          <small className="informes-message informes-message--error" role="alert">{rejectedDeliveryText(rejection)}</small>
        )}
        {existing.sentExportId && !rejection && <small>Enviado a la oficina</small>}
        {existing.sentExportId && !rejection && delivered
          ? null
          // Un rechazo del PC no se reenvía solo: al marcarla de nuevo sale un resultado nuevo (otro id) y el viejo queda como estaba.
          : <button type="button" className="informes-btn agenda-btn" onClick={() => open(existing.partial && !partialBlock ? 'partial' : existing.status)}>{rejection ? 'Marcar de nuevo' : 'Cambiar'}</button>}
      </div>
    );
  }

  if (mode === null) {
    return (
      <div className="agenda-actions">
        <button type="button" className="informes-btn informes-btn--primary agenda-btn" disabled={locked} onClick={() => open('delivered')}>Entregado</button>
        <button type="button" className="informes-btn agenda-btn" disabled={locked} onClick={() => open('not_delivered')}>No entregado</button>
        {detailOn && lines.length > 0 && (
          partialBlock
            ? <small className="informes-hint">{partialBlock}</small>
            : <button type="button" className="informes-btn agenda-btn agenda-actions__wide" disabled={locked} onClick={() => open('partial')}>Entrega parcial</button>
        )}
        {locked && <small className="informes-hint">Se podrá marcar ese día.</small>}
      </div>
    );
  }

  return (
    <form className="agenda-form" onSubmit={event => event.preventDefault()}>
      {mode === 'partial' && (
        <fieldset className="agenda-partial">
          <legend>¿Cuánto entregaste de cada renglón?</legend>
          {lines.map(line => (
            <label key={line.lineId} className="informes-field agenda-partial__row">
              <span>{line.name} <small className="informes-num">(pedido {formatMilli(orderedMilli(line))})</small></span>
              <input
                inputMode="decimal" value={amounts[line.lineId] ?? ''} aria-label={`Entregado de ${line.name}`}
                onChange={event => setAmounts(current => ({ ...current, [line.lineId]: event.target.value }))}
              />
            </label>
          ))}
          <small className="informes-hint">Solo es un registro para la oficina: no cambia dinero ni existencias.</small>
        </fieldset>
      )}
      {mode !== 'not_delivered' ? (
        <label className="informes-field">
          {due !== undefined && due > 0 ? (
            <>
              <span>Monto cobrado (opcional)</span>
              <MoneyInput value={collected} onValueChange={raw => setCollected(raw)}
                placeholder={minorToInput(due)} aria-label="Monto cobrado"
              />
              <button type="button" className="informes-link" onClick={() => setCollected(minorToInput(due))}>Cobré el total ({formatMoney(due)})</button>
            </>
          ) : (
            <small className="informes-hint">¿Te pagaron algo que estaba fiado? Regístralo en «Fiados» como abono: así baja la deuda.</small>
          )}
          {mode === 'partial' && (
            <textarea rows={2} maxLength={DELIVERY_NOTE_MAX} value={note} onChange={event => setNote(event.target.value)} aria-label="Nota (opcional)" placeholder="Nota (opcional)" />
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
      <div className="agenda-actions">
        <ActionButton
          className="informes-btn informes-btn--primary agenda-btn" onAction={save} pendingLabel="Guardando…"
          label={mode === 'partial' ? 'Guardar parcial' : mode === 'delivered' ? 'Guardar entregado' : 'Guardar no entregado'}
        />
        <button type="button" className="informes-btn agenda-btn" onClick={() => setMode(null)}>Cancelar</button>
      </div>
    </form>
  );
}
