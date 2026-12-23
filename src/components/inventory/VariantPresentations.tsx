import React, { useCallback, useEffect, useState } from 'react';
import type { ProductVariant } from '../../types';
import {
  listPresentations, previewPresentation, savePresentation, setPresentationActive,
} from '../../services/presentations.service';
import {
  KIND_LABELS, RULE_LABELS, describeStock, fractionUnits, hasDuplicateUnits, parsePackUnits,
  percentToBps, presentationChip, suggestBarcode,
  type Presentation, type PresentationInput, type PresentationKind, type PresentationPreview,
  type PriceRule,
} from '../../utils/presentations';
import { formatMoney, minorToInput, parseMoneyInput, MONEY_DEFAULTS } from '../../utils/format';
import { actorField, getOperatorOrNull } from '../../utils/preferences';
import './VariantPresentations.css';
import { ActionSpinner } from '../ui/ActionButton';

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : typeof error === 'string' ? error : 'Error desconocido';

const STEPS = [
  { value: 1, label: 'Sin redondeo' },
  { value: 100, label: 'A $1' },
  { value: 5000, label: 'A $50' },
  { value: 10000, label: 'A $100' },
  { value: 50000, label: 'A $500' },
  { value: 100000, label: 'A $1.000' },
];

interface Props {
  variant: ProductVariant;
  /** Avisa al padre para refrescar chips y «96 u · 8 cajas». */
  onChanged?: () => void;
}

interface FormState {
  id?: number;
  name: string;
  kind: PresentationKind;
  units: string;
  barcode: string;
  rule: PriceRule;
  referenceId: string;
  adjustPercent: string;
  step: number;
  manualPrice: string;
  forPurchase: boolean;
  forSale: boolean;
}

const emptyForm = (kind: PresentationKind): FormState => ({
  name: kind === 'otro' ? '' : KIND_LABELS[kind], kind, units: '', barcode: '',
  rule: 'unidad', referenceId: '', adjustPercent: '0', step: 1, manualPrice: '',
  forPurchase: true, forSale: true,
});

const formFrom = (p: Presentation): FormState => ({
  id: p.id, name: p.name, kind: p.kind, units: String(p.units), barcode: p.barcode ?? '',
  rule: p.price_rule, referenceId: p.reference_id ? String(p.reference_id) : '',
  adjustPercent: String(p.adjust_bps / 100), step: p.rounding_step,
  manualPrice: p.price_rule === 'manual' ? minorToInput(p.price) : '',
  forPurchase: p.for_purchase, forSale: p.for_sale,
});

/** Para cambiar solo una casilla sin perder el resto (el precio manual se conserva). */
const inputFrom = (p: Presentation, patch: Partial<PresentationInput>): PresentationInput => ({
  id: p.id, variant_id: p.variant_id, name: p.name, kind: p.kind, units: p.units,
  barcode: p.barcode, price_rule: p.price_rule, reference_id: p.reference_id,
  adjust_bps: p.adjust_bps, rounding_step: p.rounding_step,
  manual_price: p.price_rule === 'manual' ? p.price : null,
  for_purchase: p.for_purchase, for_sale: p.for_sale,
  ...actorField('performed_by'), ...patch,
});

export const VariantPresentations: React.FC<Props> = ({ variant, onChanged }) => {
  const [items, setItems] = useState<Presentation[]>([]);
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState<FormState | null>(null);
  const [advanced, setAdvanced] = useState(false);
  const [preview, setPreview] = useState<PresentationPreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ text: string; kind: 'ok' | 'error' } | null>(null);

  const load = useCallback(async () => {
    try {
      setItems(await listPresentations(variant.id));
    } catch (error) {
      setMessage({ text: `No se pudieron cargar las presentaciones: ${errorMessage(error)}`, kind: 'error' });
    } finally {
      setLoading(false);
    }
  }, [variant.id]);

  useEffect(() => { void load(); }, [load]);

  const activeBoxes = items.filter(p => p.is_active && p.price_rule !== 'caja');
  const activeBox = items.find(p => p.is_active && p.kind === 'caja');

  const buildInput = useCallback((f: FormState): PresentationInput | null => {
    const units = parsePackUnits(f.units);
    const bps = percentToBps(f.adjustPercent);
    if (units === null || bps === null || !f.name.trim()) return null;
    const manual = f.rule === 'manual' ? parseMoneyInput(f.manualPrice) : null;
    if (f.rule === 'manual' && manual === null) return null;
    if (f.rule === 'caja' && !f.referenceId) return null;
    return {
      id: f.id, variant_id: variant.id, name: f.name.trim(), kind: f.kind, units,
      barcode: f.barcode.trim() || null, price_rule: f.rule,
      reference_id: f.rule === 'caja' ? Number(f.referenceId) : null,
      adjust_bps: bps, rounding_step: f.step, manual_price: manual,
      for_purchase: f.forPurchase, for_sale: f.forSale,
      ...actorField('performed_by'),
    };
  }, [variant.id]);

  // Vista previa: lo mismo que calcula el servidor, antes de guardar.
  useEffect(() => {
    if (!form) return;
    const input = buildInput(form);
    if (!input) { setPreview(null); setPreviewError(null); return; }
    let cancelled = false;
    const timer = setTimeout(() => {
      previewPresentation(input)
        .then(p => { if (!cancelled) { setPreview(p); setPreviewError(null); } })
        .catch(e => { if (!cancelled) { setPreview(null); setPreviewError(errorMessage(e)); } });
    }, 250);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [form, buildInput]);

  const openNew = (kind: PresentationKind) => {
    const next = emptyForm(kind);
    if ((kind === 'media' || kind === 'cuarto') && activeBox) {
      const units = kind === 'media' ? fractionUnits(activeBox.units, 1, 2) : fractionUnits(activeBox.units, 1, 4);
      if (units) {
        next.units = String(units);
        next.rule = 'caja';
        next.referenceId = String(activeBox.id);
        next.barcode = '';
      }
    }
    setForm(next);
    setAdvanced(kind === 'otro');
    setPreview(null);
    setMessage(null);
  };

  const setKind = (kind: PresentationKind) =>
    setForm(f => (f ? { ...f, kind, name: f.name.trim() ? f.name : kind === 'otro' ? '' : KIND_LABELS[kind] } : f));

  const input = form ? buildInput(form) : null;
  const unitsNumber = form ? parsePackUnits(form.units) : null;
  const duplicate = form && unitsNumber !== null && hasDuplicateUnits(items, unitsNumber, form.id);
  const unitsInvalid = form !== null && form.units !== '' && unitsNumber === null;

  const save = async () => {
    if (!form || !input) return;
    setSaving(true);
    try {
      const saved = await savePresentation(input);
      setForm(null);
      setMessage({
        kind: 'ok',
        text: saved.for_sale && saved.barcode
          ? `Guardada. Se vende con el código ${saved.barcode}.`
          : 'Guardada.',
      });
      await load();
      onChanged?.();
    } catch (error) {
      setMessage({ text: `No se pudo guardar: ${errorMessage(error)}`, kind: 'error' });
    } finally {
      setSaving(false);
    }
  };

  const patchBox = async (p: Presentation, patch: Partial<PresentationInput>) => {
    try {
      const saved = await savePresentation(inputFrom(p, patch));
      setMessage({
        kind: 'ok',
        text: patch.for_sale && saved.barcode ? `Ahora se vende con el código ${saved.barcode}.` : 'Guardado.',
      });
      await load();
      onChanged?.();
    } catch (error) {
      setMessage({ text: `No se pudo guardar: ${errorMessage(error)}`, kind: 'error' });
      await load();
    }
  };

  const toggleActive = async (p: Presentation) => {
    try {
      await setPresentationActive(p.id, !p.is_active, getOperatorOrNull());
      setMessage({ kind: 'ok', text: p.is_active ? 'Presentación desactivada.' : 'Presentación activada.' });
      await load();
      onChanged?.();
    } catch (error) {
      setMessage({ text: `No se pudo cambiar: ${errorMessage(error)}`, kind: 'error' });
    }
  };

  return (
    <section className="var-pres" aria-labelledby={`var-pres-title-${variant.id}`}>
      <div className="var-pres-head">
        <h3 id={`var-pres-title-${variant.id}`} className="var-pres-title">¿Viene en cajas o paquetes?</h3>
        <div className="var-pres-add">
          <button type="button" className="btn btn-ghost" onClick={() => openNew('caja')}>+ Caja</button>
          <button type="button" className="btn btn-ghost" onClick={() => openNew('media')}
            disabled={!activeBox || !fractionUnits(activeBox.units, 1, 2)}
            title={activeBox ? 'Media caja de la caja activa' : 'Crea primero la caja'}>
            + Media caja
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => openNew('otro')}>+ Otra…</button>
        </div>
      </div>
      <p className="form-hint">
        El inventario siempre se cuenta en unidades. La caja solo dice cuántas unidades trae.
        Si ya se vendió o se envió a los celulares no se pueden cambiar sus unidades: crea otra y desactiva esta.
      </p>

      <p className="var-pres-stock">
        Stock: <strong>{describeStock(variant.stock, items.filter(p => p.is_active)).units}</strong>
        {describeStock(variant.stock, items.filter(p => p.is_active)).equivalents.map(e => (
          <span key={e} className="var-pres-eq">{e}</span>
        ))}
      </p>

      {message && (
        <p className={`var-pres-msg var-pres-msg--${message.kind}`} role={message.kind === 'error' ? 'alert' : 'status'}>
          {message.text}
        </p>
      )}

      {loading ? <p className="form-hint">Cargando…</p> : items.length === 0 ? (
        <p className="form-hint">Sin presentaciones: se vende solo por unidad.</p>
      ) : (
        <ul className="var-pres-list">
          {items.map(p => (
            <li key={p.id} className={`var-pres-row ${p.is_active ? '' : 'var-pres-row--off'}`}>
              <div className="var-pres-main">
                <span className="var-pres-chip">{presentationChip(p)}</span>
                {!p.is_active && <span className="var-pres-tag">inactiva</span>}
                <span className="var-pres-price tabular">{formatMoney(p.price)}</span>
                <span className="var-pres-code">{p.barcode ? `código ${p.barcode}` : 'solo PC'}</span>
              </div>
              <div className="var-pres-checks">
                <label className="var-pres-check">
                  <input type="checkbox" checked={p.for_purchase} disabled={!p.is_active}
                    onChange={e => void patchBox(p, { for_purchase: e.target.checked })} />
                  Se compra por esta presentación
                </label>
                <label className="var-pres-check">
                  <input type="checkbox" checked={p.for_sale} disabled={!p.is_active}
                    onChange={e => void patchBox(p, { for_sale: e.target.checked })} />
                  Se vende
                </label>
              </div>
              <div className="var-pres-actions">
                <button type="button" className="btn btn-ghost" onClick={() => {
                  setForm(formFrom(p)); setAdvanced(p.price_rule !== 'unidad' || p.adjust_bps !== 0);
                  setPreview(null); setMessage(null);
                }}>Editar</button>
                <button type="button" className="btn btn-ghost" onClick={() => void toggleActive(p)}>
                  {p.is_active ? 'Desactivar' : 'Activar'}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {form && (
        <div className="var-pres-editor" role="group" aria-label={form.id ? 'Editar presentación' : 'Nueva presentación'}>
          <div className="form-row">
            <div className="form-field">
              <label className="form-label" htmlFor={`vp-name-${variant.id}`}>Nombre</label>
              <input id={`vp-name-${variant.id}`} className="form-input" maxLength={80} value={form.name}
                placeholder="Caja" onChange={e => setForm({ ...form, name: e.target.value })} />
            </div>
            <div className="form-field">
              <label className="form-label" htmlFor={`vp-units-${variant.id}`}>Trae (unidades) <span className="required">*</span></label>
              <input id={`vp-units-${variant.id}`} className={`form-input ${unitsInvalid ? 'form-input--error' : ''}`}
                inputMode="numeric" value={form.units} placeholder="12"
                onChange={e => setForm({ ...form, units: e.target.value.replace(/\D/g, '') })} />
              {unitsInvalid && <span className="form-error">Escribe de 2 a 100.000 unidades. Para «1 por caja» usa la unidad.</span>}
              {duplicate && <span className="form-hint">Ya hay otra presentación activa con {unitsNumber} unidades.</span>}
            </div>
          </div>

          <div className="var-pres-checks">
            <label className="var-pres-check">
              <input type="checkbox" checked={form.forPurchase}
                onChange={e => setForm({ ...form, forPurchase: e.target.checked })} />
              Se compra por esta presentación
            </label>
            <label className="var-pres-check">
              <input type="checkbox" checked={form.forSale}
                onChange={e => setForm({ ...form, forSale: e.target.checked })} />
              Se vende
            </label>
          </div>
          {form.forSale && !form.barcode.trim() && (
            <span className="form-hint">Sin código manual se genera uno automático (PR + número) al guardar.</span>
          )}

          <button type="button" className="var-pres-link" aria-expanded={advanced}
            onClick={() => setAdvanced(a => !a)}>
            {advanced ? 'Ocultar avanzado' : 'Avanzado (precio, código, tipo)'}
          </button>

          {advanced && (
            <div className="var-pres-advanced">
              <div className="form-row">
                <div className="form-field">
                  <label className="form-label" htmlFor={`vp-kind-${variant.id}`}>Tipo</label>
                  <select id={`vp-kind-${variant.id}`} className="form-input" value={form.kind}
                    onChange={e => setKind(e.target.value as PresentationKind)}>
                    {Object.entries(KIND_LABELS).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                  </select>
                </div>
                <div className="form-field">
                  <label className="form-label" htmlFor={`vp-code-${variant.id}`}>Código para el celular</label>
                  <input id={`vp-code-${variant.id}`} className="form-input" value={form.barcode}
                    placeholder={suggestBarcode(variant.barcode, unitsNumber ?? 0) || 'Automático'}
                    onChange={e => setForm({ ...form, barcode: e.target.value })} />
                </div>
              </div>
              <div className="form-row">
                <div className="form-field">
                  <label className="form-label" htmlFor={`vp-rule-${variant.id}`}>Cómo se calcula el precio</label>
                  <select id={`vp-rule-${variant.id}`} className="form-input" value={form.rule}
                    onChange={e => setForm({ ...form, rule: e.target.value as PriceRule })}>
                    {Object.entries(RULE_LABELS).map(([k, label]) => (
                      <option key={k} value={k}
                        disabled={k === 'caja' && activeBoxes.filter(p => p.id !== form.id).length === 0}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>
                {form.rule === 'caja' && (
                  <div className="form-field">
                    <label className="form-label" htmlFor={`vp-ref-${variant.id}`}>Caja de referencia</label>
                    <select id={`vp-ref-${variant.id}`} className="form-input" value={form.referenceId}
                      onChange={e => setForm({ ...form, referenceId: e.target.value })}>
                      <option value="">Elegir…</option>
                      {activeBoxes.filter(p => p.id !== form.id).map(p => (
                        <option key={p.id} value={p.id}>{p.name} ({p.units} u) — {formatMoney(p.price)}</option>
                      ))}
                    </select>
                  </div>
                )}
                {form.rule === 'manual' && (
                  <div className="form-field">
                    <label className="form-label" htmlFor={`vp-manual-${variant.id}`}>Precio ({MONEY_DEFAULTS.currency})</label>
                    <input id={`vp-manual-${variant.id}`} className="form-input" inputMode="decimal" value={form.manualPrice}
                      onChange={e => setForm({ ...form, manualPrice: e.target.value })} />
                  </div>
                )}
              </div>
              {form.rule !== 'manual' && (
                <div className="form-row">
                  <div className="form-field">
                    <label className="form-label" htmlFor={`vp-adj-${variant.id}`}>Ajuste del prorrateo (%)</label>
                    <input id={`vp-adj-${variant.id}`} className="form-input" inputMode="decimal" value={form.adjustPercent}
                      onChange={e => setForm({ ...form, adjustPercent: e.target.value })} />
                    <span className="form-hint">Negativo = descuento por comprar la presentación; positivo = recargo.</span>
                  </div>
                  <div className="form-field">
                    <label className="form-label" htmlFor={`vp-step-${variant.id}`}>Redondeo</label>
                    <select id={`vp-step-${variant.id}`} className="form-input" value={form.step}
                      onChange={e => setForm({ ...form, step: Number(e.target.value) })}>
                      {STEPS.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
                    </select>
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="form-hint" role="status" aria-live="polite">
            {previewError ? <strong>{previewError}</strong> : preview ? (
              <>
                <div><strong>Precio de la presentación: {formatMoney(preview.price)}</strong> ({preview.units} unidades)</div>
                <div>Sueltas costarían {formatMoney(preview.loose_price)}
                  {preview.saving > 0 ? ` · ahorro ${formatMoney(preview.saving)}` : preview.saving < 0 ? ` · recargo ${formatMoney(-preview.saving)}` : ''}</div>
                <div>Costo {preview.cost > 0 ? formatMoney(preview.cost) : 'sin costo registrado'}
                  {preview.margin_bps !== null && preview.cost > 0 && ` · margen ${(preview.margin_bps / 100).toFixed(1)} %`}</div>
              </>
            ) : 'Escribe el nombre y las unidades para ver el precio antes de guardar.'}
          </div>

          <div className="var-pres-actions">
            <button type="button" className="btn btn-ghost" onClick={() => setForm(null)}>Cancelar</button>
            <button type="button" className="btn btn-primary" disabled={saving || !input || !preview}
              onClick={() => void save()}>
              {saving ? <><ActionSpinner /> Guardando…</> : 'Guardar presentación'}
            </button>
          </div>
        </div>
      )}
    </section>
  );
};
