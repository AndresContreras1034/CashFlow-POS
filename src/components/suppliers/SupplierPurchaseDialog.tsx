import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listSuppliers } from '../../services/suppliers.service';
import {
  createSupplierPurchase,
  listSupplierPurchaseCatalog,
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
import { formatAttributes, formatMoney } from '../../utils/format';
import { actorField } from '../../utils/preferences';
import {
  addDays,
  catalogToRow,
  costToInput,
  nextFreePresentation,
  optionToRow,
  proposedCost,
  removeDraftRow,
  restoreDraftRow,
  summaryText,
  validateDraft,
  type DraftLine,
} from '../../utils/supplierPurchase';
import { ActionButton } from '../ui/ActionButton';
import { Modal } from '../ui/Modal';
import { PurchaseLinesTable } from './PurchaseLinesTable';
import { SupplierLinkPicker } from './SupplierLinkPicker';
import './SuppliersBase.css';
import './SupplierPurchaseDialog.css';

interface Props {
  /** `purchase`: factura normal. `inventory`: «Entrada por proveedor» (rejilla del catálogo). */
  mode?: 'purchase' | 'inventory';
  today: string;
  currencyDecimals: number;
  /** Proveedor preseleccionado (por ejemplo, el filtro de la pantalla de historial). */
  initialSupplierId?: number;
  /**
   * El proveedor llega decidido por quien abre el formulario (p. ej. Inventario → «Entrada por
   * proveedor» con el proveedor ya elegido) y no se puede cambiar. Con `initialSupplierId`.
   */
  lockSupplier?: boolean;
  onClose: () => void;
  onCreated: (detail: SupplierPurchaseDetail) => void;
}

export const SupplierPurchaseDialog: React.FC<Props> = ({
  mode = 'purchase',
  today,
  currencyDecimals,
  initialSupplierId,
  lockSupplier = false,
  onClose,
  onCreated,
}) => {
  const inventory = mode === 'inventory';
  // La clave se fija al abrir: reenviar la misma compra nunca duplica el stock.
  const idempotencyKey = useRef(crypto.randomUUID());
  const submitting = useRef(false);
  const created = useRef<SupplierPurchaseDetail | null>(null);
  const keySeq = useRef(0);
  const nextKey = () => `row-${keySeq.current++}`;

  const [suppliers, setSuppliers] = useState<SupplierOverview[] | null>(null);
  const [suppliersError, setSuppliersError] = useState<string | null>(null);
  const [supplierId, setSupplierId] = useState<number | ''>(initialSupplierId ?? '');
  const [purchasedOn, setPurchasedOn] = useState(today);
  const [invoice, setInvoice] = useState('');
  const [payment, setPayment] = useState<PurchasePaymentStatus>('paid');
  const [dueOn, setDueOn] = useState('');
  const [notes, setNotes] = useState('');
  const [rows, setRows] = useState<DraftLine[]>([]);
  const [removedNote, setRemovedNote] = useState<{ row: DraftLine; index: number } | null>(null);
  const [linkPicker, setLinkPicker] = useState(false);
  const [linkNotice, setLinkNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [catalogLoaded, setCatalogLoaded] = useState(false);
  const [filter, setFilter] = useState('');
  const [onlyLow, setOnlyLow] = useState(false);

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

  // «Entrada por proveedor»: al elegir proveedor se carga SU catálogo (cantidades vacías).
  useEffect(() => {
    if (!inventory) return;
    if (supplierId === '') {
      setRows(current => current.filter(row => row.origin === 'added'));
      setCatalogLoaded(false);
      return;
    }
    let cancelled = false;
    setCatalogLoading(true);
    setCatalogError(null);
    listSupplierPurchaseCatalog(supplierId)
      .then(entries => {
        if (cancelled) return;
        setRows(current => {
          const inCatalog = new Set(entries.map(entry => entry.variant_id));
          const kept = current.filter(row => row.origin === 'added' && !inCatalog.has(row.variantId));
          const fresh = entries.map(entry => catalogToRow(
            entry, `cat-${entry.variant_id}`, formatAttributes(entry.attributes), currencyDecimals,
          ));
          return [...fresh, ...kept];
        });
        setCatalogLoaded(true);
      })
      .catch(cause => { if (!cancelled) { setCatalogError(errorMessage(cause)); setCatalogLoaded(false); } })
      .finally(() => { if (!cancelled) setCatalogLoading(false); });
    return () => { cancelled = true; };
  }, [inventory, supplierId, currencyDecimals]);

  useEffect(() => {
    const text = debouncedSearch.trim();
    if (text === '' || supplierId === '') {
      setResults([]);
      setSearchError(null);
      return;
    }
    let cancelled = false;
    setSearching(true);
    // U-02: solo productos vinculados a ESTE proveedor.
    searchPurchaseVariants(text, 15, supplierId)
      .then(found => { if (!cancelled) { setResults(found); setSearchError(null); } })
      .catch(cause => { if (!cancelled) setSearchError(errorMessage(cause)); })
      .finally(() => { if (!cancelled) setSearching(false); });
    return () => { cancelled = true; };
  }, [debouncedSearch, supplierId]);

  const validation = useMemo(
    () => validateDraft(rows, currencyDecimals, { skipEmpty: inventory }),
    [rows, currencyDecimals, inventory],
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
  const hasQuantities = rows.some(row => row.quantity.trim() !== '');

  const addVariant = (option: PurchaseVariantOption) => {
    setRows(current => {
      if (current.some(row => row.variantId === option.variant_id)) return current;
      return [...current, optionToRow(
        option, nextKey(), formatAttributes(option.attributes), currencyDecimals,
      )];
    });
    setSearch('');
    setResults([]);
  };

  const updateRow = (key: string, patch: Partial<DraftLine>) => {
    setRows(current => current.map(row => row.key === key ? { ...row, ...patch } : row));
  };

  /** F-02: quita la fila solo en pantalla (no toca stock ni deudas hasta confirmar) y deja deshacer. */
  const removeRow = (key: string) => {
    const result = removeDraftRow(rows, key);
    if (!result.removed) return;
    setRows(result.rows);
    setRemovedNote({ row: result.removed, index: result.index });
  };

  const undoRemove = () => {
    if (!removedNote) return;
    setRows(current => restoreDraftRow(current, removedNote.row, removedNote.index));
    setRemovedNote(null);
  };

  // El aviso «quitado · Deshacer» se va solo.
  useEffect(() => {
    if (!removedNote) return;
    const timer = setTimeout(() => setRemovedNote(null), 8000);
    return () => clearTimeout(timer);
  }, [removedNote]);

  const changeSupplier = (value: number | '') => {
    setSupplierId(value);
    setRemovedNote(null);
    setSearch('');
    setResults([]);
    // En la factura normal las filas son del proveedor anterior: no se arrastran.
    if (!inventory) setRows([]);
  };

  /** Recién vinculados desde el selector: se traen con su stock, costo y cajas y se agregan. */
  const addLinked = useCallback(async (linkedIds: number[]) => {
    if (typeof supplierId !== 'number' || linkedIds.length === 0) return;
    const wanted = new Set(linkedIds);
    const entries = await listSupplierPurchaseCatalog(supplierId);
    setRows(current => {
      const present = new Set(current.map(row => row.variantId));
      const fresh = entries
        .filter(entry => wanted.has(entry.variant_id) && !present.has(entry.variant_id))
        .map(entry => {
          const row = catalogToRow(
            entry, nextKey(), formatAttributes(entry.attributes), currencyDecimals,
          );
          return inventory ? row : { ...row, quantity: '1', origin: 'added' as const };
        });
      return [...current, ...fresh];
    });
  }, [supplierId, currencyDecimals, inventory]);

  /** «+ otra presentación de este producto»: otra fila del mismo producto (cajas y sueltas). */
  const addPresentation = (key: string) => {
    setRows(current => {
      const index = current.findIndex(row => row.key === key);
      if (index < 0) return current;
      const source = current[index];
      const next = nextFreePresentation(current, source.variantId);
      if (!next.ok) return current;
      const fresh: DraftLine = {
        ...source,
        key: nextKey(),
        presentationId: next.presentationId,
        quantity: inventory ? '' : '1',
        unitCost: costToInput(proposedCost(source, next.presentationId), currencyDecimals),
        origin: 'added',
      };
      // Se inserta tras la última fila de ese producto.
      let last = index;
      current.forEach((row, i) => { if (row.variantId === source.variantId) last = i; });
      return [...current.slice(0, last + 1), fresh, ...current.slice(last + 1)];
    });
  };

  const close = () => { if (!submitting.current) onClose(); };

  const save = async (): Promise<string> => {
    if (!canSave || validation.lines === null || typeof supplierId !== 'number') {
      throw new Error('Revisa los datos de la compra');
    }
    if (submitting.current) throw new Error('La compra ya se está registrando');
    submitting.current = true;
    setSaving(true);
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
      created.current = detail;
      return `Compra #${detail.purchase.id} registrada`;
    } catch (cause) {
      // La misma clave de idempotencia se conserva: reintentar nunca duplica el stock.
      submitting.current = false;
      setSaving(false);
      throw cause;
    }
  };

  const needle = filter.trim().toLowerCase();
  const visibleRows = useMemo(() => {
    if (!inventory) return rows;
    const lowVariants = new Set(
      rows.filter(row => row.stockMin !== undefined && row.stock <= row.stockMin).map(row => row.variantId),
    );
    return rows.filter(row => {
      if (onlyLow && !lowVariants.has(row.variantId)) return false;
      return needle === '' || `${row.name} ${row.detail}`.toLowerCase().includes(needle);
    });
  }, [rows, inventory, needle, onlyLow]);

  const alreadyAdded = new Set(rows.map(row => row.variantId));
  const productCount = validation.groups.length;
  const showTable = rows.length > 0;

  return (
    <Modal
      title={inventory ? 'Entrada por proveedor' : 'Nueva compra a proveedor'}
      onClose={close}
      width={1040}
    >
      <div className="supplier-purchase">
        <p className="supplier-purchase-intro">
          {inventory
            ? 'Registra lo que llegó como una factura de compra: sube el stock y, si queda pendiente, crea la deuda. '
            : 'Al confirmar, las unidades suben al inventario y el costo de cada producto se actualiza con el promedio ponderado. Solo se pueden agregar productos que ya existen en el inventario. '}
          Esto entra en unidades; las cajas son solo cómo las cuentas.
        </p>

        <div className="supplier-purchase-grid">
          <label className="supplier-purchase-field">
            <span>Proveedor</span>
            <select
              className="suppliers-input"
              value={supplierId}
              disabled={saving || suppliers === null || lockSupplier
                || (inventory && hasQuantities) || (!inventory && rows.length > 0)}
              onChange={event => changeSupplier(event.target.value === '' ? '' : Number(event.target.value))}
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
            {inventory && hasQuantities && !lockSupplier && (
              <span className="supplier-purchase-hint">Para cambiar de proveedor, vacía primero las cantidades.</span>
            )}
            {!inventory && rows.length > 0 && !lockSupplier && (
              <span className="supplier-purchase-hint">Para cambiar de proveedor, quita primero los productos.</span>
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
              <option value="pending">Pendiente de pago (se registra en Cuentas · Por pagar)</option>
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

        {inventory && supplierId !== '' && (
          <div className="supplier-purchase-filters">
            <label className="supplier-purchase-field supplier-purchase-filter-text">
              <span>Filtrar la lista del proveedor</span>
              <input
                className="suppliers-input"
                type="search"
                value={filter}
                placeholder="Nombre del producto…"
                onChange={event => setFilter(event.target.value)}
              />
            </label>
            <label className="supplier-purchase-check">
              <input
                type="checkbox"
                checked={onlyLow}
                onChange={event => setOnlyLow(event.target.checked)}
              />
              Ver solo con faltante (stock ≤ mínimo)
            </label>
          </div>
        )}

        <div className="supplier-purchase-search">
          <label className="supplier-purchase-field">
            <span>
              {inventory
                ? 'Agregar otro producto de este proveedor (nombre, SKU o código)'
                : 'Agregar producto de este proveedor (nombre, SKU o código de barras)'}
            </span>
            <input
              className="suppliers-input"
              type="search"
              value={search}
              placeholder={supplierId === '' ? 'Elige primero un proveedor' : 'Escribe para buscar…'}
              disabled={saving || supplierId === ''}
              onChange={event => setSearch(event.target.value)}
            />
          </label>
          {supplierId !== '' && (
            <div className="supplier-purchase-search-actions">
              <button
                type="button"
                className="suppliers-btn"
                disabled={saving}
                onClick={() => { setLinkNotice(null); setLinkPicker(true); }}
              >
                Vincular un producto a este proveedor
              </button>
              <span className="supplier-purchase-hint">
                Solo se compran productos vinculados al proveedor.
              </span>
            </div>
          )}
          {linkNotice && <span className="supplier-purchase-hint" role="status">✓ {linkNotice}</span>}
          {searchError && <span className="supplier-purchase-field-error" role="alert">{searchError}</span>}
          {search.trim() !== '' && supplierId !== '' && (
            <ul className="supplier-purchase-results" aria-label="Resultados de la búsqueda">
              {searching && results.length === 0 && <li className="supplier-purchase-hint">Buscando…</li>}
              {!searching && !searchError && results.length === 0 && debouncedSearch.trim() === search.trim() && (
                <li className="supplier-purchase-hint">
                  Este proveedor no tiene un producto con ese dato. Si es suyo, usa
                  «Vincular un producto a este proveedor».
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
                      {(option.packs?.length ?? 0) > 0 ? ' · viene en cajas' : ''}
                      {alreadyAdded.has(option.variant_id) ? ' · ya agregado' : ''}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {removedNote && (
          <div className="supplier-purchase-removed" role="status">
            <span>✕ «{removedNote.row.name}» quitado de la compra (aún no se registró nada).</span>
            <button type="button" className="suppliers-btn" onClick={undoRemove}>Deshacer</button>
          </div>
        )}

        {inventory && catalogLoading && (
          <div className="supplier-purchase-empty" role="status">Cargando los productos del proveedor…</div>
        )}
        {inventory && catalogError && (
          <div className="supplier-purchase-error" role="alert">{catalogError}</div>
        )}
        {inventory && supplierId === '' && rows.length === 0 && (
          <div className="supplier-purchase-empty" role="status">
            Elige un proveedor para ver sus productos.
          </div>
        )}
        {inventory && catalogLoaded && !catalogLoading && rows.length === 0 && (
          <div className="supplier-purchase-empty" role="status">
            Aún no le has comprado nada a este proveedor: busca un producto para agregarlo.
          </div>
        )}
        {!inventory && rows.length === 0 && supplierId !== '' && (
          <div className="supplier-purchase-empty" role="status">
            Aún no hay productos en esta compra. Búscalos arriba para agregarlos.
          </div>
        )}

        {showTable && (
          <>
            <PurchaseLinesTable
              rows={visibleRows}
              allRows={rows}
              validation={validation}
              decimals={currencyDecimals}
              disabled={saving}
              mode={mode}
              onChange={updateRow}
              onRemove={removeRow}
              onAddPresentation={addPresentation}
            />
            {inventory && visibleRows.length === 0 && (
              <div className="supplier-purchase-empty" role="status">
                Ningún producto coincide con el filtro.
              </div>
            )}
            {inventory && rows.length >= 500 && (
              <span className="supplier-purchase-hint">
                Se muestran los primeros 500 productos del proveedor; usa la búsqueda para el resto.
              </span>
            )}
          </>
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
            {summaryText(productCount, validation.units, validation.packCount)} · Total{' '}
            {validation.lines ? formatMoney(validation.total) : '—'}
          </strong>
          {pendingNeedsTotal && (
            <span className="supplier-purchase-field-error" role="alert">
              Una compra pendiente de pago necesita un total mayor a cero.
            </span>
          )}
          {validation.formError && hasQuantities && (
            <span className="supplier-purchase-field-error" role="alert">{validation.formError}</span>
          )}
        </div>

        <div className="supplier-purchase-actions">
          <button type="button" className="suppliers-btn" disabled={saving} onClick={close}>
            Cancelar
          </button>
          <ActionButton
            className="suppliers-btn suppliers-btn-primary"
            disabled={!canSave}
            pendingLabel="Registrando…"
            errorPrefix="No se pudo registrar la compra"
            action={save}
            onSuccess={() => { if (created.current) onCreated(created.current); }}
          >Confirmar compra</ActionButton>
        </div>
      </div>
      {linkPicker && typeof supplierId === 'number' && (
        <SupplierLinkPicker
          supplierId={supplierId}
          onClose={() => setLinkPicker(false)}
          onNotify={(message, type) => { if (type !== 'error') setLinkNotice(message); }}
          onSaved={ids => {
            setLinkPicker(false);
            addLinked(ids).catch(cause => setCatalogError(errorMessage(cause)));
          }}
        />
      )}
    </Modal>
  );
};
