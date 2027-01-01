import { MoneyInput } from '../../components/ui/MoneyInput';
import { useBackToClose } from '../../hooks/useBackToClose';
import { playFeedback, primeFeedback } from '../../utils/actionFeedback';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { SaleDetail, VariantWithProduct } from '../../types';
import type { SaleEditReason } from '../../types/workforce';
import { searchVariants } from '../../services/inventory.service';
import { editSale } from '../../services/sales.service';
import { askConfirm } from '../../utils/askConfirm';
import { errorMessage } from '../../utils/audit';
import { formatMoney, minorToInput, parseMoneyInput } from '../../utils/format';
import { EDIT_REASONS, MAX_REVISIONS, diffSnapshots, snapshotOf } from '../../utils/saleEdit';
import { useCapabilities } from '../../hooks/useCapabilities';
import { NO_FIADO_NOTICE } from '../../utils/pcCapabilities';
import { isFractionalItem } from '../../utils/fractionalWire';
import { formatQty } from '../../utils/quantity';
import { IntQuantityInput } from '../../components/sales/IntQuantityInput';
import './SaleEditor.css';

/**
 * `qty_milli` solo en una línea fraccionaria (variante «Caja»): su cantidad se muestra pero NO se cambia aquí (la fracción se
 * respeta tal cual: se manda `qty_milli` igual) y su importe es el que se calculó al vender (`gross`), sin recalcular.
 */
interface Line { variant_id: number; name: string; unit_price: number; quantity: number; discount: number; qty_milli?: number; gross?: number }

/** Unidades (con fracciones: milésimas/1000) → texto con coma decimal. */
const qtyText = (units: number): string => formatQty(Math.round(units * 1000));

interface Props {
  sale: SaleDetail;
  onClose: () => void;
  onSaved: (sale: SaleDetail) => void;
}

/** Pantalla de edición de una venta propia (solo celular). Cliente, fecha y precios no se tocan. */
export default function SaleEditor({ sale, onClose, onSaved }: Props) {
  // «Atrás» de Android cierra el editor en vez de salir de la pantalla.
  useBackToClose(true, onClose);
  const canCredit = useCapabilities().fiados;
  const [lines, setLines] = useState<Line[]>(() => sale.items.map(item => ({
    variant_id: item.variant_id,
    name: sale.item_names.find(name => name.item_id === item.id)?.product_name ?? 'Producto',
    unit_price: item.unit_price, quantity: item.quantity, discount: item.discount,
    ...(isFractionalItem(item) ? { qty_milli: item.qty_milli, gross: item.subtotal + item.discount } : {}),
  })));
  const oldGeneral = Math.max(0, sale.discount - sale.items.reduce((sum, item) => sum + item.discount, 0));
  const [general, setGeneral] = useState(minorToInput(oldGeneral));
  const [notes, setNotes] = useState(sale.notes ?? '');
  const [paidText, setPaidText] = useState<string | null>(null);
  const [dueDate, setDueDate] = useState(sale.credit?.due_date ?? '');
  const [reason, setReason] = useState<SaleEditReason | ''>('');
  const [reasonNote, setReasonNote] = useState('');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<VariantWithProduct[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  // El foco entra a la ventana (teclado/lector); no se mueve a un campo para no abrir el teclado sin pedirlo.
  useEffect(() => { panelRef.current?.focus(); }, []);

  useEffect(() => {
    const text = query.trim();
    if (text.length < 2) { setResults([]); return undefined; }
    let live = true;
    const timer = setTimeout(() => {
      searchVariants(text).then(found => { if (live) setResults(found.slice(0, 8)); }).catch(() => { if (live) setResults([]); });
    }, 200);
    return () => { live = false; clearTimeout(timer); };
  }, [query]);

  const generalMinor = parseMoneyInput(general || '0');
  const gross = lines.reduce((sum, line) => sum + (line.gross ?? line.unit_price * line.quantity), 0);
  const discount = lines.reduce((sum, line) => sum + line.discount, 0) + (generalMinor ?? 0);
  const total = gross - discount;
  const oldCredit = sale.credit?.amount ?? 0;
  // Con fiado, lo que se agrega tampoco se ha pagado: sube el fiado, no «Pagado».
  const autoPaid = oldCredit > 0 && total > sale.total
    ? sale.total - oldCredit
    : total - Math.min(oldCredit, Math.max(0, total));
  const paidMinor = paidText === null ? autoPaid : parseMoneyInput(paidText || '0');
  const credit = paidMinor === null ? null : total - paidMinor;

  const diff = useMemo(() => {
    const before = snapshotOf(sale, {});
    const after = {
      total, discount, notes: notes.trim() || null, paid: paidMinor ?? 0, credit: credit ?? 0,
      items: lines.map(line => ({
        barcode: `SIN-CODIGO-${line.variant_id}`, name: line.name,
        ...(line.qty_milli !== undefined ? { quantity: 0, quantity_milli: line.qty_milli } : { quantity: line.quantity }),
        unit_price: line.unit_price, discount: line.discount,
      })),
    };
    return diffSnapshots(before, after);
  }, [sale, lines, total, discount, notes, paidMinor, credit]);

  const setQuantity = (variantId: number, quantity: number) =>
    setLines(current => current.map(line => line.variant_id === variantId ? { ...line, quantity: Math.max(1, quantity) } : line));
  const remove = (variantId: number) => setLines(current => current.filter(line => line.variant_id !== variantId));
  const add = (variant: VariantWithProduct) => {
    setLines(current => current.some(line => line.variant_id === variant.id)
      ? current.map(line => line.variant_id === variant.id && line.qty_milli === undefined ? { ...line, quantity: line.quantity + 1 } : line)
      : [...current, { variant_id: variant.id, name: variant.product_name, unit_price: variant.price, quantity: 1, discount: 0 }]);
    setQuery('');
    setResults([]);
  };

  async function save() {
    if (saving) return;
    if (!reason) { setError('Elige el motivo de la edición.'); return; }
    if (lines.length === 0) { setError('La venta debe quedar con al menos un producto; para quitarla, anúlala.'); return; }
    if (generalMinor === null) { setError('El descuento no es válido.'); return; }
    if (paidMinor === null || credit === null || paidMinor < 0 || credit < 0) { setError('Pagado y fiado deben sumar el total.'); return; }
    primeFeedback();
    // Sin `fiados` en el PC no se puede aumentar el fiado (la jornada entera sería rechazada).
    if (!canCredit && credit > oldCredit) { setError(NO_FIADO_NOTICE); return; }
    setSaving(true);
    setError(null);
    const input = {
      items: lines.map(line => ({
        variant_id: line.variant_id, quantity: line.quantity, ...(line.qty_milli !== undefined ? { qty_milli: line.qty_milli } : {}),
        discount: line.discount,
      })),
      discount: generalMinor,
      notes: notes.trim() || null,
      paid_amount: paidMinor,
      credit: credit > 0 ? { amount: credit, due_date: dueDate.trim() || null, note: sale.credit?.note ?? null } : null,
      reason,
      note: reasonNote.trim() || null,
    };
    try {
      let saved: SaleDetail;
      try {
        saved = await editSale(sale.id, input);
      } catch (e) {
        const message = errorMessage(e);
        if (!message.startsWith('Stock insuficiente')) throw e;
        if (!(await askConfirm(`${message} ¿Guardar la edición de todos modos?`, 'Guardar así'))) { setSaving(false); return; }
        saved = await editSale(sale.id, { ...input, allow_oversell: true });
      }
      playFeedback('success');
      onSaved(saved);
    } catch (e) {
      setError(errorMessage(e));
      playFeedback('error');
      setSaving(false);
    }
  }

  const left = MAX_REVISIONS - (sale.revision ?? 0);
  // Portal bajo <body>: dentro de .mobile-layout__main (container-type) `position: fixed` queda atrapado y detrás de otras capas.
  return createPortal(
    <div className="sale-editor-backdrop" role="dialog" aria-modal="true" aria-label={`Editar venta #${sale.id}`}>
      <div className="sale-editor" ref={panelRef} tabIndex={-1}>
        <header className="sale-editor-header">
          <h2>Editar venta #{sale.id}</h2>
          <button className="btn" type="button" onClick={onClose} disabled={saving} aria-label="Cerrar">✕</button>
        </header>
        <p className="sale-editor-hint">
          El cliente, la fecha y los precios no cambian. Te quedan {left} {left === 1 ? 'edición' : 'ediciones'} de esta venta.
        </p>

        <ul className="sale-editor-lines">
          {lines.map(line => (
            <li key={line.variant_id}>
              <span className="sale-editor-name">{line.name}<small>{formatMoney(line.unit_price)} c/u</small></span>
              <span className="sale-editor-qty">
                <button type="button" className="btn" aria-label={`Menos ${line.name}`}
                  onClick={() => setQuantity(line.variant_id, line.quantity - 1)} disabled={saving || line.quantity <= 1 || line.qty_milli !== undefined}>−</button>
                {line.qty_milli !== undefined
                  ? <input type="text" readOnly aria-label={`Cantidad de ${line.name} (fraccionaria, no se cambia aquí)`} value={formatQty(line.qty_milli)} />
                  : <IntQuantityInput aria-label={`Cantidad de ${line.name}`} value={line.quantity}
                    onValue={quantity => setQuantity(line.variant_id, quantity)} disabled={saving} />}
                <button type="button" className="btn" aria-label={`Más ${line.name}`}
                  onClick={() => setQuantity(line.variant_id, line.quantity + 1)} disabled={saving || line.qty_milli !== undefined}>+</button>
              </span>
              <button type="button" className="btn btn-danger" aria-label={`Quitar ${line.name}`}
                onClick={() => remove(line.variant_id)} disabled={saving || lines.length <= 1}>Quitar</button>
            </li>
          ))}
        </ul>

        <div className="form-field">
          <label htmlFor="sale-edit-search">Agregar producto (a precio de hoy)</label>
          <input id="sale-edit-search" className="form-input" value={query} onChange={event => setQuery(event.target.value)}
            placeholder="Nombre o código" disabled={saving} />
          {results.length > 0 && (
            <ul className="sale-editor-results">
              {results.map(variant => (
                <li key={variant.id}>
                  <button type="button" className="btn" onClick={() => add(variant)}>
                    {variant.product_name} · {formatMoney(variant.price)} · stock {variant.stock}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="form-field">
          <label htmlFor="sale-edit-discount">Descuento general</label>
          <MoneyInput id="sale-edit-discount" className="form-input" value={general}
            onValueChange={setGeneral} disabled={saving} />
        </div>
        <div className="form-field">
          <label htmlFor="sale-edit-notes">Notas de la venta</label>
          <textarea id="sale-edit-notes" className="form-input" maxLength={200} value={notes}
            onChange={event => setNotes(event.target.value)} disabled={saving} />
        </div>

        <div className="sale-editor-money">
          <strong>Total: {formatMoney(total)}</strong>
          <div className="form-field">
            <label htmlFor="sale-edit-paid">Pagado</label>
            <MoneyInput id="sale-edit-paid" className="form-input"
              value={paidText ?? minorToInput(autoPaid)} onValueChange={setPaidText} disabled={saving} />
          </div>
          <span>Fiado: {credit === null ? '—' : formatMoney(credit)}</span>
          {!canCredit && <small role="status" data-testid="no-fiado-notice">{NO_FIADO_NOTICE}</small>}
          {credit !== null && credit > 0 && (
            <div className="form-field">
              <label htmlFor="sale-edit-due">Vence (opcional)</label>
              <input id="sale-edit-due" className="form-input" type="date" value={dueDate}
                onChange={event => setDueDate(event.target.value)} disabled={saving} />
            </div>
          )}
        </div>

        <div className="form-field">
          <label htmlFor="sale-edit-reason">Motivo</label>
          <select id="sale-edit-reason" className="form-input" value={reason}
            onChange={event => setReason(event.target.value as SaleEditReason | '')} disabled={saving}>
            <option value="">Elige…</option>
            {EDIT_REASONS.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
          </select>
        </div>
        <div className="form-field">
          <label htmlFor="sale-edit-note">Nota del motivo{reason === 'other' ? ' (obligatoria)' : ''}</label>
          <input id="sale-edit-note" className="form-input" maxLength={300} value={reasonNote}
            onChange={event => setReasonNote(event.target.value)} disabled={saving} />
        </div>

        <section className="sale-editor-diff" aria-label="Antes y ahora">
          <h3>Antes → Ahora</h3>
          {!diff.changed && <p>Sin cambios todavía.</p>}
          <ul>
            {diff.lines.map(line => (
              <li key={line.barcode}>
                {line.name}: {line.kind === 'added' ? `se agrega (${qtyText(line.after)})` : line.kind === 'removed' ? `se quita (${qtyText(line.before)})` : `${qtyText(line.before)} → ${qtyText(line.after)}`}
              </li>
            ))}
            {diff.total && <li>Total: {formatMoney(diff.total[0])} → {formatMoney(diff.total[1])}</li>}
            {diff.discount && <li>Descuento: {formatMoney(diff.discount[0])} → {formatMoney(diff.discount[1])}</li>}
            {diff.paid && <li>Pagado: {formatMoney(diff.paid[0])} → {formatMoney(diff.paid[1])}</li>}
            {diff.credit && <li>Fiado: {formatMoney(diff.credit[0])} → {formatMoney(diff.credit[1])}</li>}
            {diff.notes && <li>Notas cambiadas</li>}
          </ul>
        </section>

        {error && <div className="form-error" role="alert">{error}</div>}
        <div className="sale-editor-actions">
          <button className="btn btn-primary" type="button" onClick={() => void save()} disabled={saving || !diff.changed}>
            {saving ? 'Guardando…' : 'Guardar edición'}
          </button>
          <button className="btn" type="button" onClick={onClose} disabled={saving}>Cancelar</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
