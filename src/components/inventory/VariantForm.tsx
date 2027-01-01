import { MoneyInput } from '../ui/MoneyInput';
import React, { useEffect, useState } from 'react';
import type { ProductVariant, CreateVariantDto, UpdateVariantDto } from '../../types';
import { generateInternalBarcode } from '../../services/inventory.service';
import {
  calcMargin, formatMargin, parseMoneyInput, minorToInput, MONEY_DEFAULTS,
} from '../../utils/format';
import { pesosInWords } from '../../utils/moneyWords';
import { VariantPresentations } from './VariantPresentations';
import { parsePackUnits } from '../../utils/presentations';
import { formatQty, parseQtyInput, qtyErrorMessage } from '../../utils/quantity';
import './ProductForm.css';
import { ActionSpinner } from '../ui/ActionButton';

interface VariantFormProps {
  productId: number;
  variant?: ProductVariant;
  /** `extras.packUnits`: solo al crear; el padre crea la presentación «Caja ×N» tras guardar. */
  onSubmit: (dto: CreateVariantDto | UpdateVariantDto, extras?: { packUnits?: number }) => Promise<void>;
  /** Tras crear/editar/desactivar una presentación (refresca chips en la ficha). */
  onPresentationsChanged?: () => void;
  onCancel: () => void;
  loading?: boolean;
}

const parseAttributes = (text: string) => {
  let genericCount = 0;

  return text
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .reduce<Record<string, string>>((acc, line) => {
      if (line.includes(':')) {
        const [key, ...rest] = line.split(':');
        const value = rest.join(':').trim();
        if (key.trim() && value) acc[key.trim()] = value;
        return acc;
      }

      // Línea sin "Clave: Valor" (ej: escribieron solo "Azul").
      // La tratamos como atributo genérico en vez de descartarla,
      // para no perder lo que el usuario ya escribió.
      genericCount += 1;
      const genericKey = genericCount === 1 ? 'Atributo' : `Atributo ${genericCount}`;
      acc[genericKey] = line;
      return acc;
    }, {});
};

const formatAttributes = (attributes: Record<string, string>) => {
  return Object.entries(attributes)
    .map(([key, value]) => `${key}: ${value}`)
    .join('\n');
};

export const VariantForm: React.FC<VariantFormProps> = ({
  productId,
  variant,
  onSubmit,
  onCancel,
  onPresentationsChanged,
  loading = false,
}) => {
  const isEdit = Boolean(variant);

  const [form, setForm] = useState({
    sku: variant?.sku ?? '',
    barcode: variant?.barcode ?? '',
    price: variant ? minorToInput(variant.price) : '0',
    cost: variant ? minorToInput(variant.cost) : '0',
    stock: variant ? formatQty(variant.stock_milli ?? variant.stock * 1000) : '0',
    fractional: variant?.fractional ?? false,
    stock_min: variant?.stock_min.toString() ?? '1',
    allow_negative: variant?.allow_negative ?? true,
    is_active: variant?.is_active ?? true,
    attributes: formatAttributes(variant?.attributes ?? {}),
    pack_units: '',
  });

  const [errors, setErrors] = useState<Record<string, string>>({});
  const [generating, setGenerating] = useState(false);

  useEffect(() => {
    if (variant) {
      setForm({
        sku: variant.sku ?? '',
        barcode: variant.barcode ?? '',
        price: minorToInput(variant.price),
        cost: minorToInput(variant.cost),
        stock: formatQty(variant.stock_milli ?? variant.stock * 1000),
        fractional: variant.fractional ?? false,
        stock_min: variant.stock_min.toString(),
        allow_negative: variant.allow_negative,
        is_active: variant.is_active,
        attributes: formatAttributes(variant.attributes),
        pack_units: '',
      });
    }
  }, [variant]);

  const [advancedOpen, setAdvancedOpen] = useState(Boolean(variant?.fractional));

  const setMoney = (field: 'price' | 'cost', raw: string) => {
    setForm(prev => ({ ...prev, [field]: raw }));
    setErrors(prev => ({ ...prev, [field]: '' }));
  };

  const setValue = (field: string) =>
    (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      const value = e.target.type === 'checkbox' ? String((e.target as HTMLInputElement).checked) : e.target.value;
      setForm(prev => ({ ...prev, [field]: value }));
      setErrors(prev => ({ ...prev, [field]: '' }));
    };

  const validate = () => {
    const errs: Record<string, string> = {};
    const price = parseMoneyInput(form.price);
    const cost = form.cost.trim() ? parseMoneyInput(form.cost) : null;
    if (price === null || price <= 0) errs.price = 'Ingresa un precio válido mayor a 0';
    if (form.cost.trim() && cost === null) errs.cost = 'Ingresa un costo válido';
    if (!isEdit) {
      const parsedStock = parseQtyInput(form.stock, form.fractional);
      if (!parsedStock.ok) errs.stock = qtyErrorMessage(parsedStock.error);
    }
    if (!form.stock_min.trim() || Number(form.stock_min) < 0) errs.stock_min = 'El stock mínimo no puede ser negativo';

    // La base de datos exige que cada variante de un mismo producto tenga
    // atributos distintos (UNIQUE product_id + attributes). Si se deja vacío,
    // dos variantes "sin atributos" chocan y el INSERT falla en el backend.
    // Por eso lo validamos aquí, antes de enviar.
    // Solo al crear: lo importado sin atributos debe poder cambiar de precio.
    if (!isEdit && Object.keys(parseAttributes(form.attributes)).length === 0) {
      errs.attributes = 'Agrega al menos un atributo que distinga esta variante (ej: Talla: M)';
    }

    if (!isEdit && form.pack_units.trim() && parsePackUnits(form.pack_units) === null) {
      errs.pack_units = 'Escribe de 2 a 100.000 unidades por caja, o deja el campo vacío';
    }

    setErrors(errs);
    return Object.keys(errs).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validate()) return;

    const parsedStock = parseQtyInput(form.stock, form.fractional);
    const initialMilli = parsedStock.ok ? parsedStock.milli : 0;

    const dto: CreateVariantDto | UpdateVariantDto = {
      product_id: productId,
      attributes: parseAttributes(form.attributes),
      sku: isEdit ? form.sku.trim() : form.sku.trim() || undefined, // al editar, vacío = borrar
      barcode: isEdit ? form.barcode.trim() : form.barcode.trim() || undefined, // al editar, vacío = borrar
      price: parseMoneyInput(form.price) ?? 0,
      cost: parseMoneyInput(form.cost) ?? 0,
      // Sin «Caja» el stock sigue siendo un entero de siempre; con «Caja» viaja exacto en milésimas.
      ...(!isEdit && !form.fractional && { stock: initialMilli / 1000 }),
      ...(!isEdit && form.fractional && { stock_milli: initialMilli }),
      fractional: form.fractional,
      stock_min: Number(form.stock_min),
      allow_negative: form.allow_negative,
      ...(isEdit && { is_active: form.is_active }),
    };

    const packUnits = !isEdit ? parsePackUnits(form.pack_units) : null;
    await onSubmit(dto, packUnits !== null ? { packUnits } : undefined);
  };

  const handleGenerateBarcode = async () => {
    setGenerating(true);
    try {
      const barcode = await generateInternalBarcode();
      setForm(prev => ({ ...prev, barcode }));
      setErrors(prev => ({ ...prev, barcode: '' }));
    } catch (error) {
      const message = typeof error === 'string' ? error : 'No se pudo generar el código';
      setErrors(prev => ({ ...prev, barcode: message }));
    } finally {
      setGenerating(false);
    }
  };

  const margin = calcMargin(parseMoneyInput(form.price) ?? 0, parseMoneyInput(form.cost) ?? 0);

  return (
    <>
    <form className="product-form" onSubmit={handleSubmit} noValidate>
      <div className="form-row">
        <div className="form-field">
          <label className="form-label" htmlFor="variant-barcode">Código de barras</label>
          <input
            id="variant-barcode"
            aria-invalid={errors.barcode ? true : undefined}
            aria-describedby={errors.barcode ? 'variant-barcode-error' : undefined}
            className={`form-input ${errors.barcode ? 'form-input--error' : ''}`}
            type="text"
            value={form.barcode}
            onChange={setValue('barcode')}
            placeholder="Ej: 7501234000011"
          />
          {!form.barcode.trim() && (
            <button
              type="button"
              className="btn btn-ghost"
              onClick={handleGenerateBarcode}
              disabled={generating}
            >
              {generating ? 'Generando…' : 'Generar código interno'}
            </button>
          )}
          {errors.barcode && <span className="form-error" id="variant-barcode-error" role="alert">{errors.barcode}</span>}
          {((variant?.barcode && form.barcode.trim() !== variant.barcode) || (variant?.sku && form.sku.trim() !== variant.sku)) && (
            <span className="form-error" role="status">
              Vas a cambiar el código. Antes importa las jornadas de los celulares: las ventas hechas con el código anterior quedarían sin producto.
            </span>
          )}
        </div>
      </div>

      <div className="form-row">
        <div className="form-field">
          <label className="form-label" htmlFor="variant-price">Precio ({MONEY_DEFAULTS.currency}) <span className="required">*</span></label>
          <MoneyInput
            id="variant-price"
            aria-invalid={errors.price ? true : undefined}
            aria-describedby={errors.price ? 'variant-price-error' : undefined}
            className={`form-input ${errors.price ? 'form-input--error' : ''}`}
            value={form.price}
            onValueChange={raw => setMoney('price', raw)}
            placeholder="Ej: 28000"
          />
          {parseMoneyInput(form.price) !== null && <span className="form-hint">{pesosInWords(parseMoneyInput(form.price) ?? 0)}</span>}
          {errors.price && <span className="form-error" id="variant-price-error" role="alert">{errors.price}</span>}
        </div>

        <div className="form-field">
          <label className="form-label" htmlFor="variant-cost">Costo ({MONEY_DEFAULTS.currency})</label>
          <MoneyInput
            id="variant-cost"
            aria-invalid={errors.cost ? true : undefined}
            aria-describedby={errors.cost ? 'variant-cost-error' : undefined}
            className={`form-input ${errors.cost ? 'form-input--error' : ''}`}
            value={form.cost}
            onValueChange={raw => setMoney('cost', raw)}
            placeholder="Ej: 15000"
          />
          {parseMoneyInput(form.cost) !== null && <span className="form-hint">{pesosInWords(parseMoneyInput(form.cost) ?? 0)}</span>}
          {errors.cost && <span className="form-error" id="variant-cost-error" role="alert">{errors.cost}</span>}
        </div>
      </div>

      <div className="form-field">
        <span className="form-label" id="variant-margin-label">Margen</span>
        <div className="form-static" role="status" aria-labelledby="variant-margin-label">{formatMargin(margin)}</div>
        {margin.kind === 'ok' && margin.percent < 0 && (
          <span className="form-hint">
            El costo es mayor al precio: esta variante se vendería con pérdida.
          </span>
        )}
      </div>

      <div className="form-row">
        <div className="form-field">
          <label className="form-label" htmlFor="variant-stock">Stock</label>
          <input
            id="variant-stock"
            aria-invalid={errors.stock ? true : undefined}
            aria-describedby={errors.stock ? 'variant-stock-error' : undefined}
            className={`form-input ${errors.stock ? 'form-input--error' : ''}`}
            type={form.fractional ? 'text' : 'number'}
            inputMode={form.fractional ? 'decimal' : undefined}
            min={form.fractional ? undefined : '0'}
            value={form.stock}
            onChange={setValue('stock')}
            disabled={isEdit}
            placeholder="0"
          />
          {errors.stock && <span className="form-error" id="variant-stock-error" role="alert">{errors.stock}</span>}
          {isEdit && (
            <span className="form-hint" id="variant-stock-hint">
              Para cambiar el stock usa Entrada, Salida o Ajuste.
            </span>
          )}
        </div>

        <div className="form-field">
          <label className="form-label" htmlFor="variant-stock_min">Stock mínimo</label>
          <input
            id="variant-stock_min"
            aria-invalid={errors.stock_min ? true : undefined}
            aria-describedby={errors.stock_min ? 'variant-stock_min-error' : undefined}
            className={`form-input ${errors.stock_min ? 'form-input--error' : ''}`}
            type="number"
            min="0"
            value={form.stock_min}
            onChange={setValue('stock_min')}
            placeholder="5"
          />
          {errors.stock_min && <span className="form-error" id="variant-stock_min-error" role="alert">{errors.stock_min}</span>}
        </div>
      </div>

      <div className="form-field">
        <label className="form-label" htmlFor="variant-attributes">
          Variedad o presentación (atributos) <span className="required">*</span>
        </label>
        <textarea
          id="variant-attributes"
          aria-invalid={errors.attributes ? true : undefined}
          aria-describedby={errors.attributes ? 'variant-attributes-hint variant-attributes-error' : 'variant-attributes-hint'}
          className={`form-input form-textarea ${errors.attributes ? 'form-input--error' : ''}`}
          value={form.attributes}
          onChange={setValue('attributes')}
          placeholder={'Sabor: Maní\nTamaño: 45 g'}
          rows={4}
        />
        <span className="form-hint" id="variant-attributes-hint">
          Cada variante del mismo producto necesita al menos un atributo que la distinga
          (talla, color, tamaño, presentación, etc.). Escribe "Clave: Valor" en cada línea,
          por ejemplo "Color: Azul". Si solo escribes el valor (ej. "Azul"), se guardará igual.
        </span>
        {errors.attributes && <span className="form-error" id="variant-attributes-error" role="alert">{errors.attributes}</span>}
      </div>

      {!isEdit && (
        <div className="form-field">
          <label className="form-label" htmlFor="variant-pack-units">¿Viene en caja o paquete? ¿Cuántas unidades trae?</label>
          <input
            id="variant-pack-units"
            aria-invalid={errors.pack_units ? true : undefined}
            aria-describedby={errors.pack_units ? 'variant-pack-units-error' : undefined}
            className={`form-input ${errors.pack_units ? 'form-input--error' : ''}`}
            type="text"
            inputMode="numeric"
            value={form.pack_units}
            onChange={e => {
              setForm(prev => ({ ...prev, pack_units: e.target.value.replace(/\D/g, '') }));
              setErrors(prev => ({ ...prev, pack_units: '' }));
            }}
            placeholder="Ej.: 12 (déjalo vacío si no viene en caja)"
          />
          <span className="form-hint">
            Escribe cuántas unidades trae cada caja. Ejemplo: una caja de 12 gaseosas → escribe 12; al guardar queda la
            presentación «Caja ×12» (1 caja = 12 unidades). El inventario siempre se cuenta en unidades, no en cajas.
            Si el producto no viene en caja, déjalo vacío. Media caja y otras presentaciones se agregan después, al editar la variante.
          </span>
          {errors.pack_units && <span className="form-error" id="variant-pack-units-error" role="alert">{errors.pack_units}</span>}
        </div>
      )}

      <details className="form-advanced" open={advancedOpen} onToggle={e => setAdvancedOpen(e.currentTarget.open)}>
        <summary>Opciones avanzadas (código SKU, fracciones, stock negativo)</summary>
        <div className="form-field">
          <label className="form-label" htmlFor="variant-sku">SKU</label>
          <input
            id="variant-sku"
            className="form-input"
            type="text"
            value={form.sku}
            onChange={setValue('sku')}
            placeholder="Automático si lo dejas vacío (SKU-00012)"
          />
        </div>

      <div className="form-field">
        <div className="form-field--inline">
          <label className="form-label" htmlFor="variant-fractional">Caja</label>
          <label className="toggle">
            <input
              id="variant-fractional"
              type="checkbox"
              checked={form.fractional}
              onChange={e => {
                setForm(prev => ({ ...prev, fractional: e.target.checked }));
                setErrors(prev => ({ ...prev, stock: '', fractional: '' }));
              }}
            />
            <span className="toggle-track" />
            <span className="toggle-label">{form.fractional ? 'Sí' : 'No'}</span>
          </label>
        </div>
        <span className="form-hint">
          Permite vender fracciones (½, ¼, ⅛…) de esta variante. El stock se cuenta con hasta 3 decimales.
          {isEdit && variant?.fractional && ' Si ya se vendió o hay stock en fracciones, no se puede volver a unidades enteras.'}
        </span>
        {form.fractional && form.pack_units.trim() && (
          <span className="form-hint">
            Ojo: «Caja» y «¿Cuántas unidades trae?» hacen casi lo mismo. Usa solo una para no duplicar la presentación.
          </span>
        )}
        {errors.fractional && <span className="form-error" role="alert">{errors.fractional}</span>}
      </div>

      <div className="form-field form-field--inline">
        <label className="form-label" htmlFor="variant-allow-negative">Permitir stock negativo</label>
        <label className="toggle">
          <input
            id="variant-allow-negative"
            type="checkbox"
            checked={form.allow_negative}
            onChange={e => setForm(prev => ({ ...prev, allow_negative: e.target.checked }))}
          />
          <span className="toggle-track" />
          <span className="toggle-label">{form.allow_negative ? 'Sí' : 'No'}</span>
        </label>
      </div>
      </details>

      {isEdit && (
        <div className="form-field form-field--inline">
          <label className="form-label" htmlFor="variant-active">Estado</label>
          <label className="toggle">
            <input
              id="variant-active"
              type="checkbox"
              checked={form.is_active}
              onChange={e => setForm(prev => ({ ...prev, is_active: e.target.checked }))}
            />
            <span className="toggle-track" />
            <span className="toggle-label">{form.is_active ? 'Activo' : 'Inactivo'}</span>
          </label>
        </div>
      )}

      <div className="form-actions">
        <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={loading}>
          Cancelar
        </button>
        <button type="submit" className="btn btn-primary" disabled={loading}>
          {loading ? <><ActionSpinner /> Guardando…</> : isEdit ? 'Guardar variante' : 'Crear variante'}
        </button>
      </div>
    </form>
    {isEdit && variant && <VariantPresentations variant={variant} onChanged={onPresentationsChanged} />}
    </>
  );
};