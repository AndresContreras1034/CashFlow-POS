import { useEffect, useMemo, useRef, useState } from 'react';
import { listSuppliers } from '../../services/suppliers.service';
import {
  createSupplierPurchase,
  searchPurchaseVariants,
} from '../../services/supplierPurchases.service';
import type { SupplierOverview } from '../../types/suppliers';
import type {
  PurchasePaymentStatus,
  PurchaseVariantOption,
  SupplierPurchaseDetail,
} from '../../types/supplierPurchases';
import { useDebounce } from '../../hooks/useDebounce';
import { errorMessage } from '../../utils/audit';
import { formatAttributes, formatMoney, moneyStep } from '../../utils/format';
import { actorField } from '../../utils/preferences';
import {
  addDays,
  MAX_PURCHASE_QUANTITY,
  validateDraft,
  type DraftLine,
} from '../../utils/supplierPurchase';
import { Modal } from '../ui/Modal';
import './SuppliersBase.css';
import './SupplierPurchaseDialog.css';

interface Props {
  today: string;
  currencyDecimals: number;
  /** Proveedor preseleccionado (por ejemplo, el filtro de la pantalla de historial). */
  initialSupplierId?: number;
  onClose: () => void;
  onCreated: (detail: SupplierPurchaseDetail) => void;
}

export const SupplierPurchaseDialog: React.FC<Props> = ({
  today,
  currencyDecimals,
  initialSupplierId,
  onClose,
  onCreated,
}) => {
  // La clave se fija al abrir: reenviar la misma compra nunca duplica el stock.
  const idempotencyKey = useRef(crypto.randomUUID());
  const submitting = useRef(false);

  const [suppliers, setSuppliers] = useState<SupplierOverview[] | null>(null);
  const [suppliersError, setSuppliersError] = useState<string | null>(null);
  const [supplierId, setSupplierId] = useState<number | ''>(initialSupplierId ?? '');
  const [purchasedOn, setPurchasedOn] = useState(today);
  const [invoice, setInvoice] = useState('');
  const [payment, setPayment] = useState<PurchasePaymentStatus>('paid');
  const [dueOn, setDueOn] = useState('');
  const [notes, setNotes] = useState('');
  const [rows, setRows] = useState<DraftLine[]>([]);
  const [saving, setSaving] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounce(search, 250);
  const [results, setResults] = useState<PurchaseVariantOption[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    listSuppliers({ is_active: true, page_size: 100 })
      .then(page => { if (!cancelled) setSuppliers(page.data); })
      .catch(cause => { if (!cancelled) setSuppliersError(errorMessage(cause)); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    const text = debouncedSearch.trim();
    if (text === '') {
      setResults([]);
      setSearchError(null);
      return;
    }
    let cancelled = false;
    setSearching(true);
    searchPurchaseVariants(text)
      .then(found => { if (!cancelled) { setResults(found); setSearchError(null); } })
      .catch(cause => { if (!cancelled) setSearchError(errorMessage(cause)); })
      .finally(() => { if (!cancelled) setSearching(false); });
    return () => { cancelled = true; };
  }, [debouncedSearch]);

  const validation = useMemo(
    () => validateDraft(rows, currencyDecimals),
    [rows, currencyDecimals],
  );
  const supplier = suppliers?.find(item => item.id === supplierId) ?? null;
  const defaultDue = supplier && purchasedOn
    ? addDays(purchasedOn, supplier.payment_terms_days ?? 0)
    : '';
  const dueError = payment === 'pending' && dueOn !== '' && dueOn < purchasedOn
    ? 'El vencimiento no puede ser anterior a la compra'
    : null;
  const pendingNeedsTotal = payment === 'pending' && validation.lines !== null && validation.total <= 0;
  const canSave = supplierId !== '' && purchasedOn !== '' && validation.lines !== null
    && !dueError && !pendingNeedsTotal && !saving;

  const addVariant = (option: PurchaseVariantOption) => {
    setRows(current => {
      if (current.some(row => row.variantId === option.variant_id)) return current;
      return [...current, {
        variantId: option.variant_id,
        name: option.product_name,
        detail: formatAttributes(option.attributes),
        stock: option.stock,
        quantity: '1',
        unitCost: option.cost > 0 ? (option.cost / 100).toFixed(currencyDecimals) : '',
      }];
    });
    setSearch('');
    setResults([]);
    setServerError(null);
  };

  const updateRow = (variantId: number, patch: Partial<DraftLine>) => {
    setRows(current => current.map(row => row.variantId === variantId ? { ...row, ...patch } : row));
    setServerError(null);
  };

  const close = () => { if (!submitting.current) onClose(); };

  const save = async () => {
    if (!canSave || submitting.current || validation.lines === null || typeof supplierId !== 'number') return;
    submitting.current = true;
    setSaving(true);
    setServerError(null);
    try {
      const detail = await createSupplierPurchase({
        idempotency_key: idempotencyKey.current,
        supplier_id: supplierId,
        invoice_number: invoice.trim() || null,
        purchased_on: purchasedOn,
        payment_status: payment,
        due_on: payment === 'pending' ? (dueOn || defaultDue || null) : null,
        notes: notes.trim() || null,
        lines: validation.lines,
        ...actorField('created_by'),
      });
      onCreated(detail);
    } catch (cause) {
      setServerError(errorMessage(cause));
      submitting.current = false;
      setSaving(false);
    }
  };

  const alreadyAdded = new Set(rows.map(row => row.variantId));

  return (
    <Modal title="Nueva compra a proveedor" onClose={close} width={960}>
      <div className="supplier-purchase">
        <p className="supplier-purchase-intro">
          Al confirmar, las unidades suben al inventario y el costo de cada producto se actualiza
          con el promedio ponderado. Solo se pueden agregar productos que ya existen en el inventario.
        </p>

        {serverError && <div className="supplier-purchase-error" role="alert">{serverError}</div>}

        <div className="supplier-purchase-grid">
          <label className="supplier-purchase-field">
            <span>Proveedor</span>
            <select
              className="suppliers-input"
              value={supplierId}
              disabled={saving || suppliers === null}
              onChange={event => setSupplierId(event.target.value === '' ? '' : Number(event.target.value))}
            >
              <option value="">{suppliers === null && !suppliersError ? 'Cargando…' : 'Elige un proveedor'}</option>
              {suppliers?.map(item => (
                <option key={item.id} value={item.id}>{item.name}</option>
              ))}
            </select>
            {suppliersError && <span className="supplier-purchase-field-error" role="alert">{suppliersError}</span>}
            {suppliers !== null && suppliers.length === 0 && (
              <span className="supplier-purchase-hint">No hay proveedores activos. Crea uno primero.</span>
            )}
          </label>
          <label className="supplier-purchase-field">
            <span>Fecha de la compra</span>
            <input
              className="suppliers-input"
              type="date"
              value={purchasedOn}
              max={today}
              disabled={saving}
              onChange={event => setPurchasedOn(event.target.value)}
            />
          </label>
          <label className="supplier-purchase-field">
            <span>N.º de factura (opcional)</span>
            <input
              className="suppliers-input"
              type="text"
              maxLength={60}
              value={invoice}
              disabled={saving}
              onChange={event => setInvoice(event.target.value)}
            />
          </label>
          <label className="supplier-purchase-field">
            <span>Pago</span>
            <select
              className="suppliers-input"
              value={payment}
              disabled={saving}
              onChange={event => setPayment(event.target.value as PurchasePaymentStatus)}
            >
              <option value="paid">Pagada</option>
              <option value="pending">Pendiente de pago (se registra en Deudas)</option>
            </select>
          </label>
          {payment === 'pending' && (
            <label className="supplier-purchase-field">
              <span>Vence el</span>
              <input
                className="suppliers-input"
                type="date"
                value={dueOn || defaultDue}
                min={purchasedOn}
                disabled={saving}
                onChange={event => setDueOn(event.target.value)}
              />
              {dueError && <span className="supplier-purchase-field-error" role="alert">{dueError}</span>}
            </label>
          )}
        </div>

        <div className="supplier-purchase-search">
          <label className="supplier-purchase-field">
            <span>Agregar producto (nombre, SKU o código de barras)</span>
            <input
              className="suppliers-input"
              type="search"
              value={search}
              placeholder="Escribe para buscar…"
              disabled={saving}
              onChange={event => setSearch(event.target.value)}
            />
          </label>
          {searchError && <span className="supplier-purchase-field-error" role="alert">{searchError}</span>}
          {search.trim() !== '' && (
            <ul className="supplier-purchase-results" aria-label="Resultados de la búsqueda">
              {searching && results.length === 0 && <li className="supplier-purchase-hint">Buscando…</li>}
              {!searching && !searchError && results.length === 0 && debouncedSearch.trim() === search.trim() && (
                <li className="supplier-purchase-hint">
                  No hay productos activos con ese dato. Crea el producto en Inventario y vuelve.
                </li>
              )}
              {results.map(option => (
                <li key={option.variant_id}>
                  <button
                    type="button"
                    className="supplier-purchase-result"
                    disabled={alreadyAdded.has(option.variant_id)}
                    onClick={() => addVariant(option)}
                  >
                    <span>
                      {option.product_name}
                      {formatAttributes(option.attributes) && ` · ${formatAttributes(option.attributes)}`}
                    </span>
                    <span className="supplier-purchase-hint">
                      Stock {option.stock}{option.barcode ? ` · ${option.barcode}` : ''}
                      {alreadyAdded.has(option.variant_id) ? ' · ya agregado' : ''}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {rows.length === 0 ? (
          <div className="supplier-purchase-empty" role="status">
            Aún no hay productos en esta compra. Búscalos arriba para agregarlos.
          </div>
        ) : (
          <div className="supplier-purchase-table-wrap">
            <table className="supplier-purchase-table">
              <caption className="suppliers-sr-only">Productos de la compra</caption>
              <thead>
                <tr>
                  <th scope="col">Producto</th>
                  <th className="suppliers-num" scope="col">Stock actual</th>
                  <th className="suppliers-num" scope="col">Cantidad</th>
                  <th className="suppliers-num" scope="col">Costo unitario</th>
                  <th className="suppliers-num" scope="col">Subtotal</th>
                  <th scope="col"><span className="suppliers-sr-only">Quitar</span></th>
                </tr>
              </thead>
              <tbody>
                {rows.map(row => {
                  const errors = validation.errors[row.variantId];
                  const line = validation.lines?.find(item => item.variant_id === row.variantId);
                  return (
                    <tr key={row.variantId}>
                      <td>
                        <span className="supplier-purchase-product">{row.name}</span>
                        {row.detail && <span className="supplier-purchase-hint">{row.detail}</span>}
                      </td>
                      <td className="suppliers-num">{row.stock}</td>
                      <td>
                        <input
                          className="suppliers-input supplier-purchase-qty"
                          type="number"
                          min={1}
                          max={MAX_PURCHASE_QUANTITY}
                          step={1}
                          inputMode="numeric"
                          aria-label={`Cantidad de ${row.name}`}
                          aria-invalid={errors?.quantity ? true : undefined}
                          value={row.quantity}
                          disabled={saving}
                          onChange={event => updateRow(row.variantId, { quantity: event.target.value })}
                        />
                        {errors?.quantity && (
                          <span className="supplier-purchase-field-error" role="alert">{errors.quantity}</span>
                        )}
                      </td>
                      <td>
                        <input
                          className="suppliers-input supplier-purchase-cost"
                          type="number"
                          min={0}
                          step={moneyStep(currencyDecimals)}
                          inputMode="decimal"
                          aria-label={`Costo unitario de ${row.name}`}
                          aria-invalid={errors?.unitCost ? true : undefined}
                          value={row.unitCost}
                          disabled={saving}
                          onChange={event => updateRow(row.variantId, { unitCost: event.target.value })}
                        />
                        {errors?.unitCost && (
                          <span className="supplier-purchase-field-error" role="alert">{errors.unitCost}</span>
                        )}
                      </td>
                      <td className="suppliers-num">
                        {line ? formatMoney(line.quantity * line.unit_cost) : '—'}
                      </td>
                      <td>
                        <button
                          type="button"
                          className="suppliers-btn"
                          aria-label={`Quitar ${row.name}`}
                          disabled={saving}
                          onClick={() => setRows(current => current.filter(item => item.variantId !== row.variantId))}
                        >Quitar</button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <label className="supplier-purchase-field">
          <span>Notas (opcional)</span>
          <textarea
            className="suppliers-textarea"
            rows={2}
            maxLength={2000}
            value={notes}
            disabled={saving}
            onChange={event => setNotes(event.target.value)}
          />
        </label>

        <div className="supplier-purchase-summary" aria-live="polite">
          <strong>
            {rows.length} {rows.length === 1 ? 'producto' : 'productos'} · {validation.units}{' '}
            {validation.units === 1 ? 'unidad' : 'unidades'} · Total{' '}
            {validation.lines ? formatMoney(validation.total) : '—'}
          </strong>
          {pendingNeedsTotal && (
            <span className="supplier-purchase-field-error" role="alert">
              Una compra pendiente de pago necesita un total mayor a cero.
            </span>
          )}
          {validation.formError && rows.length > 0 && (
            <span className="supplier-purchase-field-error" role="alert">{validation.formError}</span>
          )}
        </div>

        <div className="supplier-purchase-actions">
          <button type="button" className="suppliers-btn" disabled={saving} onClick={close}>
            Cancelar
          </button>
          <button
            type="button"
            className="suppliers-btn suppliers-btn-primary"
            disabled={!canSave}
            onClick={() => void save()}
          >{saving ? 'Registrando…' : 'Confirmar compra'}</button>
        </div>
      </div>
    </Modal>
  );
};
