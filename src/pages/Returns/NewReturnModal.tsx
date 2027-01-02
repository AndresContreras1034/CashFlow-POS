import { ActionSpinner } from '../../components/ui/ActionButton';
import { playSound } from '../../utils/sound';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Modal } from '../../components/ui/Modal';
import { CustomerPicker, type CustomerRef } from '../../components/customers/CustomerPicker';
import { useSettings } from '../../context/AppContext';
import { createSale, listSales } from '../../services/sales.service';
import { ReplacementPicker, replacementTotal, type ReplacementLine } from './ReplacementPicker';
import { getCustomer } from '../../services/customers.service';
import {
  createSaleReturn,
  getReturnableSale,
  listDeliverersForReturns,
  listRoutesForReturns,
  previewSaleReturn,
} from '../../services/returns.service';
import type { Sale } from '../../types';
import type {
  OptionsResult,
  ReturnDestination,
  ReturnPreview,
  ReturnDetail,
  ReturnReason,
  ReturnableSale,
} from '../../types/returns';
import type { ReturnSuggestion } from '../../types/sellerReports';
import { suggestedQuantity } from '../../utils/sellerReports';
import { errorMessage } from '../../utils/audit';
import { addDays } from '../../utils/deliveries';
import { newIdempotencyKey, todayInTimeZone } from '../../utils/debts';
import { formatAttributes, formatDate, formatMoney } from '../../utils/format';
import { actorField } from '../../utils/preferences';
import { parseSaleNumber } from '../../utils/salesFilters';
import {
  DESTINATION_LABELS,
  REASON_CODES,
  REASON_LABELS,
  parseQuantity,
  reasonNeedsNote,
} from '../../utils/returns';

interface Props {
  onClose: () => void;
  /** `note`: lo que hay que cobrar o entregar cuando fue un cambio por otro producto. */
  onCreated: (detail?: ReturnDetail, note?: string) => void;
  /** Sugerencia de un informe del vendedor: solo precarga, el administrador decide. */
  suggestion?: ReturnSuggestion;
}

interface Row {
  quantity: string;
  destination: ReturnDestination;
}

/** Qué dinero se mueve en un cambio: la deuda que bajó no se devuelve en efectivo. */
function exchangeNote(detail: ReturnDetail, replacement: number): string {
  const off = detail.credit_applied ?? 0;
  const net = replacement - (detail.total_value - off);
  const debt = off > 0 ? `Se descontaron ${formatMoney(off)} de la deuda. ` : '';
  if (net > 0) return `Cambio registrado. ${debt}El cliente paga ${formatMoney(net)}.`;
  if (net < 0) return `Cambio registrado. ${debt}Devuélvele al cliente ${formatMoney(-net)}.`;
  return `Cambio registrado. ${debt}No hay dinero de por medio.`;
}

const EMPTY_OPTIONS: OptionsResult = { options: [], notice: null };

export function NewReturnModal({ onClose, onCreated, suggestion }: Props) {
  const { settings } = useSettings();
  const today = todayInTimeZone(settings.timezone);
  // Una sola clave por devolución: un reintento tras un error no la duplica.
  const key = useRef(newIdempotencyKey());

  const [saleNumber, setSaleNumber] = useState('');
  const [customer, setCustomer] = useState<CustomerRef | null>(suggestion?.customer ?? null);
  // Por defecto, el último mes: al abrir ya se ven las ventas para elegir.
  const [dateFrom, setDateFrom] = useState(() => addDays(today, -30));
  const [dateTo, setDateTo] = useState(today);
  const [names, setNames] = useState<Record<number, string>>({});
  const [found, setFound] = useState<Sale[] | null>(null);
  const [searching, setSearching] = useState(false);

  const [sale, setSale] = useState<ReturnableSale | null>(null);
  const [rows, setRows] = useState<Record<number, Row>>({});
  const [reason, setReason] = useState<ReturnReason>(suggestion?.reason ?? 'damaged');
  const [note, setNote] = useState(suggestion?.note ?? '');
  const [date, setDate] = useState(today);
  const [routes, setRoutes] = useState<OptionsResult>(EMPTY_OPTIONS);
  const [deliverers, setDeliverers] = useState<OptionsResult>(EMPTY_OPTIONS);
  const [routeId, setRouteId] = useState('');
  const [delivererId, setDelivererId] = useState('');

  const [preview, setPreview] = useState<ReturnPreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const previewRequest = useRef(0);
  const [exchange, setExchange] = useState(false);
  const [replacement, setReplacement] = useState<ReplacementLine[]>([]);
  // Si la devolución ya quedó y solo falló el producto nuevo, el reintento no la repite.
  const done = useRef<ReturnDetail | null>(null);
  const saleKey = useRef(newIdempotencyKey());
  const replacementValue = replacementTotal(replacement);

  useEffect(() => {
    listRoutesForReturns().then(setRoutes).catch(cause => setError(errorMessage(cause)));
    listDeliverersForReturns().then(setDeliverers).catch(cause => setError(errorMessage(cause)));
  }, []);

  const search = async () => {
    setError(null);
    setFound(null);
    const number = saleNumber.trim() ? parseSaleNumber(saleNumber) : null;
    if (saleNumber.trim() && number === null) {
      setError('El número de venta no es válido. Ejemplo: 12 o T-000012.');
      return;
    }
    if (number === null && !customer && !dateFrom && !dateTo) {
      setError('Escribe un número de venta, o elige un cliente o un rango de fechas.');
      return;
    }
    setSearching(true);
    try {
      const response = await listSales({
        sale_id: number,
        customer_id: customer?.id ?? null,
        date_from: dateFrom || null,
        date_to: dateTo || null,
        status: 'completed',
        page_size: 15,
      });
      setFound(response.data);
      const ids = [...new Set(response.data.flatMap(item => (item.customer_id ? [item.customer_id] : [])))];
      const known = await Promise.all(ids.map(id => getCustomer(id)
        .then(found => [id, found?.name ?? ''] as const).catch(() => [id, ''] as const)));
      setNames(Object.fromEntries(known));
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSearching(false);
    }
  };

  const searched = useRef(false);
  useEffect(() => {
    if (searched.current) return;
    searched.current = true;
    void search();
  }); // una sola vez, al abrir

  const chooseSale = async (saleId: number) => {
    setError(null);
    try {
      const detail = await getReturnableSale(saleId);
      setSale(detail);
      setRows(
        Object.fromEntries(
          detail.items.map(item => [item.sale_item_id, {
            quantity: suggestion ? suggestedQuantity(item.product_name, suggestion.items, item.available) : '',
            destination: 'restock' as const,
          }]),
        ),
      );
      setPreview(null);
    } catch (cause) {
      setError(errorMessage(cause));
    }
  };

  /** Líneas válidas con cantidad > 0, o el motivo por el que aún no se puede calcular. */
  const selection = useMemo(() => {
    if (!sale) return { items: [], problem: null as string | null };
    const items = [];
    for (const item of sale.items) {
      const row = rows[item.sale_item_id];
      if (!row || row.quantity.trim() === '') continue;
      const quantity = parseQuantity(row.quantity, item.available);
      if (quantity === null) {
        return {
          items: [],
          problem: `${item.product_name}: escribe un número entero entre 0 y ${item.available}.`,
        };
      }
      if (quantity > 0) {
        items.push({ sale_item_id: item.sale_item_id, quantity, destination: row.destination });
      }
    }
    return { items, problem: null };
  }, [sale, rows]);

  useEffect(() => {
    if (!sale || selection.problem || selection.items.length === 0) {
      setPreview(null);
      setPreviewError(selection.problem);
      return;
    }
    const id = ++previewRequest.current;
    setPreviewError(null);
    previewSaleReturn(sale.sale_id, selection.items)
      .then(result => {
        if (id === previewRequest.current) setPreview(result);
      })
      .catch(cause => {
        if (id === previewRequest.current) {
          setPreview(null);
          setPreviewError(errorMessage(cause));
        }
      });
  }, [sale, selection]);

  const noteMissing = reasonNeedsNote(reason) && note.trim() === '';
  const canSave =
    !!sale?.returnable && selection.items.length > 0 && !selection.problem && !noteMissing &&
    !!date && !!preview && !previewError && !saving && (!exchange || replacementValue > 0);

  const save = async () => {
    if (!sale || !canSave) return;
    setSaving(true);
    setError(null);
    try {
      const created = done.current ?? await createSaleReturn({
        idempotency_key: key.current,
        sale_id: sale.sale_id,
        route_id: routeId ? Number(routeId) : null,
        deliverer_id: delivererId ? Number(delivererId) : null,
        deliverer_name: null, // el nombre real lo guarda el servidor
        return_date: date,
        reason_code: reason,
        reason_note: note.trim() || null,
        items: selection.items,
        ...actorField('created_by'),
      });
      done.current = created;
      let exchangeMessage: string | undefined;
      if (exchange) {
        await createSale({
          customer_id: sale.customer_id,
          items: replacement.map(line => ({ variant_id: line.variant.id, quantity: line.quantity })),
          payments: [{ method: 'cash', amount: replacementValue }],
          notes: `Cambio por devolución de la venta #${sale.sale_id}`,
          idempotency_key: saleKey.current,
          ...actorField('created_by'),
        });
        exchangeMessage = exchangeNote(created, replacementValue);
      }
      playSound('success');
      onCreated(created, exchangeMessage);
    } catch (cause) {
      playSound('error');
      setError(done.current
        ? `La devolución ya quedó, pero el producto nuevo no: ${errorMessage(cause)}. Corrígelo y confirma otra vez.`
        : errorMessage(cause));
    } finally {
      setSaving(false);
    }
  };

  const setRow = (id: number, patch: Partial<Row>) =>
    setRows(current => ({ ...current, [id]: { ...current[id], ...patch } }));

  return (
    <Modal title="Nueva devolución" onClose={onClose} width={820}>
      <div className="returns-form">
        {error && <div className="returns-error" role="alert">{error}</div>}

        {suggestion && (
          <div className="returns-suggestion" role="note">
            <strong>Sugerencia del informe de {suggestion.workerName}</strong>
            <span>
              Tienda: {suggestion.storeName}. Productos reportados:{' '}
              {suggestion.items.map(item => `${item.quantity} × ${item.name}`).join(', ')}.
            </span>
            <span className="returns-muted">
              Elige la venta real y confirma las cantidades: el informe no crea nada por sí solo.
            </span>
          </div>
        )}

        {!sale && (
          <section className="returns-section">
            <h3>1. Elige la venta</h3>
            <p className="returns-muted">Al elegirla salen sus productos y escribes cuántos devuelve.</p>
            <div className="returns-search">
              <div className="returns-field">
                <label htmlFor="ret-sale-number">N.º de venta</label>
                <input id="ret-sale-number" className="form-input" value={saleNumber}
                  onChange={e => setSaleNumber(e.target.value)} placeholder="#12 o T-000012" />
              </div>
              <div className="returns-field">
                <label>Cliente</label>
                <CustomerPicker value={customer} onChange={setCustomer} />
              </div>
              <div className="returns-field">
                <label htmlFor="ret-from">Desde</label>
                <input id="ret-from" type="date" className="form-input" value={dateFrom}
                  onChange={e => setDateFrom(e.target.value)} />
              </div>
              <div className="returns-field">
                <label htmlFor="ret-to">Hasta</label>
                <input id="ret-to" type="date" className="form-input" value={dateTo}
                  onChange={e => setDateTo(e.target.value)} />
              </div>
              <button type="button" className="btn btn-primary" disabled={searching}
                onClick={() => void search()}>
                {searching ? 'Buscando…' : 'Buscar'}
              </button>
            </div>
            {found && found.length === 0 && (
              <p className="returns-muted">No hay ventas completadas con ese criterio.</p>
            )}
            {found && found.length > 0 && (
              <table className="returns-table">
                <thead>
                  <tr><th>Venta</th><th>Fecha</th><th>Cliente</th><th className="num">Total</th><th /></tr>
                </thead>
                <tbody>
                  {found.map(item => (
                    <tr key={item.id}>
                      <td>#{item.id}</td>
                      <td>{formatDate(item.created_at)}</td>
                      <td>{(item.customer_id && names[item.customer_id]) || 'Sin cliente'}</td>
                      <td className="num">{formatMoney(item.total)}</td>
                      <td className="num">
                        <button type="button" className="btn" onClick={() => void chooseSale(item.id)}>
                          Elegir
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        )}

        {sale && (
          <>
            <section className="returns-section">
              <div className="returns-sale-head">
                <div>
                  <h3>Venta #{sale.sale_id}</h3>
                  <p className="returns-muted">
                    {sale.customer_name ?? 'Consumidor final'} · {formatDate(sale.created_at)} ·{' '}
                    {formatMoney(sale.total)}
                  </p>
                </div>
                <button type="button" className="btn" disabled={saving}
                  onClick={() => { setSale(null); setPreview(null); }}>
                  Cambiar venta
                </button>
              </div>
              {!sale.returnable && (
                <div className="returns-error" role="alert">{sale.blocked_reason}</div>
              )}
              <table className="returns-table">
                <thead>
                  <tr>
                    <th>Producto</th><th className="num">Vendido</th><th className="num">Ya devuelto</th>
                    <th className="num">Disponible</th><th>Devolver</th><th>Destino</th>
                  </tr>
                </thead>
                <tbody>
                  {sale.items.map(item => (
                    <tr key={item.sale_item_id}>
                      <td>
                        {item.product_name}
                        {formatAttributes(item.attributes) && (
                          <span className="returns-muted"> · {formatAttributes(item.attributes)}</span>
                        )}
                      </td>
                      <td className="num">{item.sold}</td>
                      <td className="num">{item.returned}</td>
                      <td className="num">{item.available}</td>
                      <td>
                        <input className="form-input returns-qty" inputMode="numeric"
                          aria-label={`Cantidad a devolver de ${item.product_name}`}
                          disabled={!sale.returnable || item.available === 0}
                          value={rows[item.sale_item_id]?.quantity ?? ''}
                          onChange={e => setRow(item.sale_item_id, { quantity: e.target.value })}
                          placeholder="0" />
                      </td>
                      <td>
                        <select className="form-input"
                          aria-label={`Destino de ${item.product_name}`}
                          disabled={!sale.returnable || item.available === 0}
                          value={rows[item.sale_item_id]?.destination ?? 'restock'}
                          onChange={e => setRow(item.sale_item_id, { destination: e.target.value as ReturnDestination })}>
                          {(Object.keys(DESTINATION_LABELS) as ReturnDestination[]).map(code => (
                            <option key={code} value={code}>{DESTINATION_LABELS[code]}</option>
                          ))}
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>

            <section className="returns-section">
              <h3>2. Motivo y ruta</h3>
              <div className="returns-grid">
                <div className="returns-field">
                  <label htmlFor="ret-reason">Motivo</label>
                  <select id="ret-reason" className="form-input" value={reason}
                    onChange={e => setReason(e.target.value as ReturnReason)}>
                    {REASON_CODES.map(code => <option key={code} value={code}>{REASON_LABELS[code]}</option>)}
                  </select>
                </div>
                <div className="returns-field">
                  <label htmlFor="ret-date">Fecha de la devolución</label>
                  <input id="ret-date" type="date" className="form-input" value={date}
                    max={today} onChange={e => setDate(e.target.value)} />
                </div>
                <div className="returns-field returns-wide">
                  <label htmlFor="ret-note">
                    Nota {reasonNeedsNote(reason) ? '(obligatoria para «Otro»)' : '(opcional)'}
                  </label>
                  <input id="ret-note" className="form-input" maxLength={300} value={note}
                    onChange={e => setNote(e.target.value)} />
                </div>
                <div className="returns-field">
                  <label htmlFor="ret-route">Ruta</label>
                  <select id="ret-route" className="form-input" value={routeId}
                    disabled={routes.options.length === 0} onChange={e => setRouteId(e.target.value)}>
                    <option value="">Sin ruta</option>
                    {routes.options.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
                  </select>
                  {routes.notice && <span className="returns-muted">{routes.notice}</span>}
                </div>
                {deliverers.options.length > 0 && (
                  <div className="returns-field">
                    <label htmlFor="ret-deliverer">Quién entregó</label>
                    <select id="ret-deliverer" className="form-input" value={delivererId}
                      disabled={deliverers.options.length === 0} onChange={e => setDelivererId(e.target.value)}>
                      <option value="">Sin asignar</option>
                      {deliverers.options.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
                    </select>
                    {deliverers.notice && <span className="returns-muted">{deliverers.notice}</span>}
                  </div>
                )}
              </div>
            </section>

            <section className="returns-section">
              <h3>3. ¿Cómo se le responde?</h3>
              <div className="returns-exchange__choice" role="group" aria-label="Cómo se le responde">
                <button type="button" aria-pressed={!exchange} onClick={() => setExchange(false)}>Con dinero</button>
                <button type="button" aria-pressed={exchange} onClick={() => setExchange(true)}>Con otro producto</button>
              </div>
              {exchange && <ReplacementPicker lines={replacement} onChange={setReplacement} />}
            </section>

            <section className="returns-summary" aria-live="polite">
              {previewError && <span className="returns-error-inline">{previewError}</span>}
              {!previewError && !preview && (
                <span className="returns-muted">Escribe las cantidades para ver el valor devuelto.</span>
              )}
              {preview && (
                <span>
                  <strong>{preview.total_units}</strong> unidades · valor devuelto{' '}
                  <strong>{formatMoney(preview.total_value)}</strong>
                  {exchange && replacementValue > 0 && (
                    <>
                      {' '}· se lleva <strong>{formatMoney(replacementValue)}</strong> ·{' '}
                      {replacementValue >= preview.total_value
                        ? <>paga la diferencia: <strong>{formatMoney(replacementValue - preview.total_value)}</strong></>
                        : <>se le devuelve: <strong>{formatMoney(preview.total_value - replacementValue)}</strong></>}
                    </>
                  )}
                </span>
              )}
            </section>
          </>
        )}

        <div className="returns-actions">
          <button type="button" className="btn" onClick={() => (done.current ? onCreated(done.current) : onClose())} disabled={saving}>Cancelar</button>
          {sale && (
            <button type="button" className="btn btn-primary action-btn" disabled={!canSave} aria-busy={saving}
              onClick={() => void save()}>
              {saving && <ActionSpinner />}
              <span>{saving ? 'Guardando…' : 'Confirmar devolución'}</span>
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}
