import React, { useCallback, useEffect, useState } from 'react';
import { Modal } from '../ui/Modal';
import type { ProductVariant } from '../../types';
import {
  listPresentations, previewPresentation, recalculatePresentations, savePresentation,
  setPresentationActive,
} from '../../services/presentations.service';
import {
  KIND_LABELS, RULE_LABELS, fractionUnits, stockInPresentations, suggestBarcode,
  type Presentation, type PresentationInput, type PresentationKind, type PresentationPreview,
  type PriceChange, type PriceRule,
} from '../../utils/presentations';
import { formatAttributes, formatMoney, minorToInput, parseMoneyInput, MONEY_DEFAULTS } from '../../utils/format';
import { actorField, getOperatorOrNull } from '../../utils/preferences';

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
  productName: string;
  variants: ProductVariant[];
  notify: (message: string, type: 'success' | 'error' | 'info') => void;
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
}

const emptyForm = (kind: PresentationKind = 'caja'): FormState => ({
  name: KIND_LABELS[kind] === 'Otra' ? '' : KIND_LABELS[kind],
  kind, units: '', barcode: '', rule: 'unidad', referenceId: '',
  adjustPercent: '0', step: 1, manualPrice: '',
});

/** Porcentaje escrito → puntos base entero, sin flotantes (−5,25 → −525). */
const percentToBps = (text: string): number | null => {
  const match = /^(-?)(\d{1,4})(?:[.,](\d{1,2}))?$/.exec(text.trim());
  if (!match) return null;
  const bps = Number(match[2]) * 100 + Number((match[3] ?? '').padEnd(2, '0'));
  return match[1] ? -bps : bps;
};

export const PresentationsPanel: React.FC<Props> = ({ productName, variants, notify }) => {
  const usable = variants.filter(v => v.is_active);
  const [variantId, setVariantId] = useState<number | null>(usable[0]?.id ?? null);
  const [items, setItems] = useState<Presentation[]>([]);
  const [loading, setLoading] = useState(false);
  const [form, setForm] = useState<FormState | null>(null);
  const [preview, setPreview] = useState<PresentationPreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [changes, setChanges] = useState<PriceChange[] | null>(null);

  const variant = variants.find(v => v.id === variantId) ?? null;

  const load = useCallback(async () => {
    if (variantId === null) { setItems([]); return; }
    setLoading(true);
    try {
      setItems(await listPresentations(variantId));
    } catch (error) {
      notify(`No se pudieron cargar las presentaciones: ${errorMessage(error)}`, 'error');
    } finally {
      setLoading(false);
    }
  }, [variantId, notify]);

  useEffect(() => { void load(); }, [load]);

  const buildInput = useCallback((f: FormState): PresentationInput | null => {
    if (!variant) return null;
    const units = Number(f.units);
    const bps = percentToBps(f.adjustPercent);
    if (!Number.isInteger(units) || bps === null) return null;
    const manual = f.rule === 'manual' ? parseMoneyInput(f.manualPrice) : null;
    if (f.rule === 'manual' && manual === null) return null;
    if (f.rule === 'caja' && !f.referenceId) return null;
    return {
      id: f.id, variant_id: variant.id, name: f.name, kind: f.kind, units,
      barcode: f.barcode.trim() || null, price_rule: f.rule,
      reference_id: f.rule === 'caja' ? Number(f.referenceId) : null,
      adjust_bps: bps, rounding_step: f.step, manual_price: manual,
      ...actorField('performed_by'),
    };
  }, [variant]);

  // Vista previa: lo mismo que calcula el servidor, antes de guardar.
  useEffect(() => {
    if (!form) return;
    const input = buildInput(form);
    if (!input || !form.name.trim()) {
      setPreview(null);
      setPreviewError(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      previewPresentation(input)
        .then(p => { if (!cancelled) { setPreview(p); setPreviewError(null); } })
        .catch(e => { if (!cancelled) { setPreview(null); setPreviewError(errorMessage(e)); } });
    }, 250);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [form, buildInput]);

  const packs = items.filter(p => p.is_active && p.price_rule !== 'caja');

  const setKind = (kind: PresentationKind) => {
    setForm(f => {
      if (!f) return f;
      const next = { ...f, kind, name: f.name || KIND_LABELS[kind] };
      const box = items.find(p => p.is_active && p.kind === 'caja');
      const fraction = kind === 'media' ? [1, 2] : kind === 'cuarto' ? [1, 4] : null;
      if (fraction && box) {
        const units = fractionUnits(box.units, fraction[0], fraction[1]);
        if (units) {
          next.units = String(units);
          next.rule = 'caja';
          next.referenceId = String(box.id);
          next.barcode = next.barcode || suggestBarcode(variant?.barcode, units);
        }
      }
      return next;
    });
  };

  const save = async () => {
    if (!form) return;
    const input = buildInput(form);
    if (!input) return;
    setSaving(true);
    try {
      await savePresentation(input);
      setForm(null);
      notify(form.id ? 'Presentación actualizada' : 'Presentación creada', 'success');
      await load();
    } catch (error) {
      notify(`No se pudo guardar: ${errorMessage(error)}`, 'error');
    } finally {
      setSaving(false);
    }
  };

  const toggle = async (p: Presentation) => {
    try {
      await setPresentationActive(p.id, !p.is_active, getOperatorOrNull());
      await load();
    } catch (error) {
      notify(`No se pudo cambiar: ${errorMessage(error)}`, 'error');
    }
  };

  const openRecalc = async () => {
    if (!variant) return;
    try {
      const list = await recalculatePresentations(variant.id, false);
      if (list.length === 0) notify('Los precios ya coinciden con las reglas', 'info');
      else setChanges(list);
    } catch (error) {
      notify(`No se pudo calcular: ${errorMessage(error)}`, 'error');
    }
  };

  const applyRecalc = async () => {
    if (!variant) return;
    setSaving(true);
    try {
      await recalculatePresentations(variant.id, true, getOperatorOrNull());
      setChanges(null);
      notify('Precios recalculados', 'success');
      await load();
    } catch (error) {
      notify(`No se pudo recalcular: ${errorMessage(error)}`, 'error');
    } finally {
      setSaving(false);
    }
  };

  if (usable.length === 0) {
    return (
      <div className="detail-section">
        <div className="section-empty"><p>Crea primero una variante activa para definir presentaciones.</p></div>
      </div>
    );
  }

  return (
    <div className="detail-section">
      <div className="section-header">
        <h2 className="section-title">Presentaciones (caja, media caja…)</h2>
        <div style={{ display: 'flex', gap: 8 }}>
          {items.some(p => p.is_active && p.price_rule !== 'manual') && (
            <button className="btn btn-ghost" onClick={() => void openRecalc()}>Recalcular precios</button>
          )}
          <button className="btn btn-primary" disabled={!variant} onClick={() => { setForm(emptyForm()); setPreview(null); }}>
            + Nueva presentación
          </button>
        </div>
      </div>
      <p className="form-hint">
        Opcional. El stock se cuenta en unidades; vender «media caja» descuenta las unidades que contiene. Si la presentación ya se vendió o se envió a los celulares no se pueden cambiar sus unidades ni su tipo: crea otra y desactiva la anterior.
        Los productos sin presentaciones se venden como siempre.
      </p>

      {usable.length > 1 && (
        <div className="form-field" style={{ maxWidth: 360 }}>
          <label className="form-label" htmlFor="pres-variant">Variante</label>
          <select id="pres-variant" className="form-input" value={variantId ?? ''}
            onChange={e => setVariantId(Number(e.target.value))}>
            {usable.map(v => (
              <option key={v.id} value={v.id}>
                {formatAttributes(v.attributes) || 'Variante única'} — {formatMoney(v.price)}
              </option>
            ))}
          </select>
        </div>
      )}

      {loading ? <p>Cargando…</p> : items.length === 0 ? (
        <div className="section-empty">
          <p>«{productName}» no tiene presentaciones. Se vende por unidad.</p>
        </div>
      ) : (
        <table className="data-table" style={{ width: '100%' }}>
          <thead>
            <tr><th>Presentación</th><th>Tipo</th><th>Unidades</th><th>Precio</th><th>Regla</th><th>Código</th><th>Cabe en stock</th><th /></tr>
          </thead>
          <tbody>
            {items.map(p => (
              <tr key={p.id} style={p.is_active ? undefined : { opacity: 0.55 }}>
                <td>{p.name}{!p.is_active && ' (inactiva)'}</td>
                <td>{KIND_LABELS[p.kind]}</td>
                <td className="tabular">{p.units}</td>
                <td className="tabular">{formatMoney(p.price)}</td>
                <td>{RULE_LABELS[p.price_rule]}{p.adjust_bps !== 0 && ` (${p.adjust_bps / 100} %)`}</td>
                <td>{p.barcode ?? <em>solo PC</em>}</td>
                <td className="tabular">{variant ? stockInPresentations(variant.stock, p.units) : '—'}</td>
                <td>
                  <button className="btn btn-ghost" onClick={() => {
                    setForm({
                      id: p.id, name: p.name, kind: p.kind, units: String(p.units),
                      barcode: p.barcode ?? '', rule: p.price_rule,
                      referenceId: p.reference_id ? String(p.reference_id) : '',
                      adjustPercent: String(p.adjust_bps / 100), step: p.rounding_step,
                      manualPrice: p.price_rule === 'manual' ? minorToInput(p.price) : '',
                    });
                    setPreview(null);
                  }}>Editar</button>
                  <button className="btn btn-ghost" onClick={() => void toggle(p)}>
                    {p.is_active ? 'Desactivar' : 'Activar'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {form && variant && (
        <Modal title={form.id ? 'Editar presentación' : 'Nueva presentación'} onClose={() => setForm(null)} width={560}>
          <div className="variant-form">
            <div className="form-row">
              <div className="form-field">
                <label className="form-label" htmlFor="pres-kind">Tipo</label>
                <select id="pres-kind" className="form-input" value={form.kind}
                  onChange={e => setKind(e.target.value as PresentationKind)}>
                  {Object.entries(KIND_LABELS).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                </select>
              </div>
              <div className="form-field">
                <label className="form-label" htmlFor="pres-name">Nombre</label>
                <input id="pres-name" className="form-input" maxLength={80} value={form.name}
                  placeholder="Media caja" onChange={e => setForm({ ...form, name: e.target.value })} />
              </div>
            </div>
            <div className="form-row">
              <div className="form-field">
                <label className="form-label" htmlFor="pres-units">Unidades que contiene</label>
                <input id="pres-units" className="form-input" inputMode="numeric" value={form.units}
                  onChange={e => setForm({ ...form, units: e.target.value.replace(/\D/g, '') })} />
              </div>
              <div className="form-field">
                <label className="form-label" htmlFor="pres-barcode">Código para el celular</label>
                <input id="pres-barcode" className="form-input" value={form.barcode}
                  placeholder="Opcional" onChange={e => setForm({ ...form, barcode: e.target.value })} />
                {!form.barcode.trim() && (
                  <span className="form-hint">Sin código solo existe en el PC; el celular no la vende.</span>
                )}
              </div>
            </div>
            <div className="form-row">
              <div className="form-field">
                <label className="form-label" htmlFor="pres-rule">Cómo se calcula el precio</label>
                <select id="pres-rule" className="form-input" value={form.rule}
                  onChange={e => setForm({ ...form, rule: e.target.value as PriceRule })}>
                  {Object.entries(RULE_LABELS).map(([k, label]) => (
                    <option key={k} value={k} disabled={k === 'caja' && packs.filter(p => p.id !== form.id).length === 0}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
              {form.rule === 'caja' && (
                <div className="form-field">
                  <label className="form-label" htmlFor="pres-ref">Caja de referencia</label>
                  <select id="pres-ref" className="form-input" value={form.referenceId}
                    onChange={e => setForm({ ...form, referenceId: e.target.value })}>
                    <option value="">Elegir…</option>
                    {packs.filter(p => p.id !== form.id).map(p => (
                      <option key={p.id} value={p.id}>{p.name} ({p.units} u) — {formatMoney(p.price)}</option>
                    ))}
                  </select>
                </div>
              )}
              {form.rule === 'manual' && (
                <div className="form-field">
                  <label className="form-label" htmlFor="pres-manual">Precio ({MONEY_DEFAULTS.currency})</label>
                  <input id="pres-manual" className="form-input" inputMode="decimal" value={form.manualPrice}
                    onChange={e => setForm({ ...form, manualPrice: e.target.value })} />
                </div>
              )}
            </div>
            {form.rule !== 'manual' && (
              <div className="form-row">
                <div className="form-field">
                  <label className="form-label" htmlFor="pres-adjust">Ajuste del prorrateo (%)</label>
                  <input id="pres-adjust" className="form-input" inputMode="decimal" value={form.adjustPercent}
                    onChange={e => setForm({ ...form, adjustPercent: e.target.value })} />
                  <span className="form-hint">Negativo = descuento por comprar la presentación; positivo = recargo.</span>
                </div>
                <div className="form-field">
                  <label className="form-label" htmlFor="pres-step">Redondeo</label>
                  <select id="pres-step" className="form-input" value={form.step}
                    onChange={e => setForm({ ...form, step: Number(e.target.value) })}>
                    {STEPS.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
                  </select>
                </div>
              </div>
            )}

            <div className="form-hint" role="status" aria-live="polite" style={{ marginTop: 12 }}>
              {previewError ? <strong>{previewError}</strong> : preview ? (
                <>
                  <div><strong>Precio de la presentación: {formatMoney(preview.price)}</strong> ({preview.units} unidades)</div>
                  <div>Sueltas costarían {formatMoney(preview.loose_price)}
                    {preview.saving > 0 ? ` · ahorro ${formatMoney(preview.saving)}` : preview.saving < 0 ? ` · recargo ${formatMoney(-preview.saving)}` : ''}</div>
                  <div>Costo {preview.cost > 0 ? formatMoney(preview.cost) : 'sin costo registrado'}
                    {preview.margin_bps !== null && preview.cost > 0 && ` · margen ${(preview.margin_bps / 100).toFixed(1)} %`}</div>
                </>
              ) : 'Completa los datos para ver el precio antes de guardar.'}
            </div>

            <div className="form-actions">
              <button className="btn btn-ghost" onClick={() => setForm(null)}>Cancelar</button>
              <button className="btn btn-primary" disabled={saving || !preview} onClick={() => void save()}>
                {saving ? 'Guardando…' : 'Guardar'}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {changes && (
        <Modal title="Recalcular precios" onClose={() => setChanges(null)} width={480}>
          <p>Estos precios cambiarían con las reglas y el precio actual de la variante:</p>
          <ul>
            {changes.map(c => (
              <li key={c.id}>{c.name}: {formatMoney(c.old_price)} → <strong>{formatMoney(c.new_price)}</strong></li>
            ))}
          </ul>
          <div className="form-actions">
            <button className="btn btn-ghost" onClick={() => setChanges(null)}>Cancelar</button>
            <button className="btn btn-primary" disabled={saving} onClick={() => void applyRecalc()}>Aplicar</button>
          </div>
        </Modal>
      )}
    </div>
  );
};
