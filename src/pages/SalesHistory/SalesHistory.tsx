import { formatQty } from '../../utils/quantity';
import { playFeedback, primeFeedback } from '../../utils/actionFeedback';
import { createPortal } from 'react-dom';
import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { save } from '@tauri-apps/plugin-dialog';
import type { Sale, SaleDetail, SaleFilterDto, SaleStatus, VoidSaleDto } from '../../types';
import { useSearchParams } from 'react-router-dom';
import { listSales, getSale, voidSale, assignSaleCustomer, listSaleReturns, listSaleEdits } from '../../services/sales.service';
import { ActionButton } from '../../components/ui/ActionButton';
import { CustomerPicker, type CustomerRef } from '../../components/customers/CustomerPicker';
import { getCustomer, getCustomerNames } from '../../services/customers.service';
import { printSaleTicket } from '../../services/billing.service';
import { savePurchasePdf } from '../../services/purchases.service';
import { formatMoney } from '../../utils/format';
import { actorField } from '../../utils/preferences';
import {
  dayLabel, detectPreset, groupSalesByDay, parseSaleNumber, presetRange, type SaleDatePreset,
} from '../../utils/salesFilters';
import { errorMessage } from '../../utils/audit';
import {
  createWorkdayInvoicesPdf,
  type InvoiceOrientation,
} from '../../utils/workdayInvoicePdf';
import { createSalesHistoryInvoice, storeAsCustomer } from '../../utils/salesHistoryInvoice';
import { getWorkerProfile } from '../../utils/workerProfile';
import { isMobileApp, useMobileLayout } from '../../utils/mobileMode';
import { saveFile } from '../../utils/saveFile';
import { exportName, localDay, unusedName } from '../../utils/exportName';
import { getSettings } from '../../services/settings.service';
import { matchesQuery } from '../../utils/storePicker';
import { useStoreAssignments } from '../../context/StoreAssignments';
import { collectionLabel, paymentLines } from '../../utils/saleCollection';
import { RETURN_REASON_LABEL, longDate, validationLabel, type ReturnReportRecord } from '../../utils/returnReports';
import type { SaleEditRecord } from '../../types/workforce';
import { blockedReason, editStatusLabel } from '../../utils/saleEdit';
import SaleEditor from './SaleEditor';
import { sentEditBlock } from '../../services/mobileApp.service';
import { useCapabilities } from '../../hooks/useCapabilities';
import { Skeleton } from '../../components/ui/Skeleton';
import { EmptyState } from '../../components/ui/EmptyState';
import { UndoSale } from '../../components/sales/UndoSale';
import { UNDO_REASON } from '../../utils/undoSale';
import { ShareInvoiceWhatsapp } from '../../components/sales/ShareInvoiceWhatsapp';
import { useSaleDelivery } from '../../hooks/useSaleDelivery';
import { DELIVERY_DETAIL, DELIVERY_SHORT } from '../../utils/saleDelivery';
import './SalesHistory.css';

const statusLabel: Record<SaleStatus, string> = {
  completed: 'Completada',
  cancelled: 'Anulada',
  refunded: 'Reembolsada',
};


export default function SalesHistory() {
  const workerView = useMobileLayout();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const { stores } = useStoreAssignments();
  const [sales, setSales] = useState<Sale[]>([]);
  const [total, setTotal] = useState(0);
  const [totalAmount, setTotalAmount] = useState(0);
  const [page, setPage] = useState(1);
  const pageSize = 20;

  const [status, setStatus] = useState<string>('');
  // En el celular se abre en "Hoy": es lo que el vendedor busca y carga mucho menos.
  const [initialRange] = useState(() =>
    workerView ? presetRange('today', new Date()) : { from: '', to: '' });
  const [dateFrom, setDateFrom] = useState(initialRange.from);
  const [dateTo, setDateTo] = useState(initialRange.to);
  const [saleNumber, setSaleNumber] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('');
  const [withReturn, setWithReturn] = useState(false);
  /** Celular: buscador por tienda (sin tildes, todas las palabras). */
  const [storeQuery, setStoreQuery] = useState('');
  const [saleReturns, setSaleReturns] = useState<Record<number, ReturnReportRecord[]>>({});
  /** Celular: ediciones de cada venta de la página (la más nueva primero). */
  const [saleEdits, setSaleEdits] = useState<Record<number, SaleEditRecord[]>>({});
  const [editing, setEditing] = useState(false);
  const deliveries = useSaleDelivery(useMemo(() => (isMobileApp() ? sales.map(sale => sale.id) : []), [sales]));
  const [cashSessionId, setCashSessionId] = useState('');
  const [filterCustomer, setFilterCustomer] = useState<CustomerRef | null>(null);
  const [applied, setApplied] = useState({
    status: '', dateFrom: initialRange.from, dateTo: initialRange.to, saleId: null as number | null,
    paymentMethod: '', cashSessionId: null as number | null, withReturn: false,
    customerId: null as number | null, storeQuery: '',
  });
  const reqRef = useRef(0);
  const [customerNames, setCustomerNames] = useState<Record<number, string>>({});

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selected, setSelected] = useState<SaleDetail | null>(null);
  // Venta ya enviada y PC sin `saleEdits`: no se edita (el PC la ignoraría y el stock divergiría).
  const [editBlock, setEditBlock] = useState<string | null>(null);
  const selectedId = selected?.id;
  const capsVersion = useCapabilities();

  // Desde una entrega («Agregar a esta factura») se llega con la venta ya abierta para editarla.
  const [params, setParams] = useSearchParams();
  const editId = Number(params.get('editar')) || null;
  useEffect(() => {
    if (editId === null || !isMobileApp()) return;
    setParams({}, { replace: true });
    void (async () => {
      try {
        const sale = await getSale(editId);
        const blocked = blockedReason(sale) ?? await sentEditBlock(editId);
        setSelected(sale);
        setEditing(blocked === null);
        if (blocked) setError(blocked);
      } catch (e) {
        setError(errorMessage(e));
      }
    })();
  }, [editId, setParams]);
  useEffect(() => {
    if (!isMobileApp() || selectedId === undefined) { setEditBlock(null); return undefined; }
    let live = true;
    sentEditBlock(selectedId).then(reason => { if (live) setEditBlock(reason); }).catch(() => { if (live) setEditBlock(null); });
    return () => { live = false; };
  }, [selectedId, capsVersion]);
  const [detailLoading, setDetailLoading] = useState(false);

  const [printing, setPrinting] = useState(false);
  const [printError, setPrintError] = useState<string | null>(null);
  const [printSuccess, setPrintSuccess] = useState(false);
  const [pdfSaving, setPdfSaving] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [pdfSuccess, setPdfSuccess] = useState(false);
  const [pdfOrientation, setPdfOrientation] = useState<InvoiceOrientation>('portrait');
  const [voidFormOpen, setVoidFormOpen] = useState(false);
  const [voidTarget, setVoidTarget] = useState<VoidSaleDto['target_status']>('cancelled');
  const [voidReason, setVoidReason] = useState('');
  const [voiding, setVoiding] = useState(false);
  const [assignOpen, setAssignOpen] = useState(false);
  const [assignValue, setAssignValue] = useState<CustomerRef | null>(null);
  const [assigning, setAssigning] = useState(false);
  const [assignNotice, setAssignNotice] = useState<string | null>(null);
  const storeName = (storeId: string | null | undefined) =>
    stores.find(store => store.id === storeId)?.name ?? 'Sin tienda';

  const ensureNames = useCallback(async (ids: (number | null)[]) => {
    const missing = [...new Set(ids.filter((id): id is number => id !== null))];
    if (missing.length === 0) return;
    try {
      const rows = await getCustomerNames(missing);
      setCustomerNames(current => {
        const next = { ...current };
        for (const row of rows) next[row.id] = row.name;
        return next;
      });
    } catch {
      // Customer names are informational; the table falls back to the customer ID.
    }
  }, []);

  const load = useCallback(async () => {
    const id = ++reqRef.current;
    setLoading(true);
    setError(null);
    try {
      const filter: SaleFilterDto = {
        status: applied.status || null,
        created_by: workerView ? getWorkerProfile().name : null,
        date_from: applied.dateFrom || null,
        date_to: applied.dateTo || null,
        sale_id: applied.saleId,
        payment_method: applied.paymentMethod || null,
        cash_session_id: applied.cashSessionId,
        with_return: applied.withReturn || null,
        customer_id: applied.customerId,
        ...(isMobileApp() && applied.storeQuery.trim()
          ? { store_ids: stores.filter(store => matchesQuery(`${store.name} ${store.address} ${store.municipality}`, applied.storeQuery)).map(store => store.id) }
          : {}),
        page,
        page_size: pageSize,
      };
      const res = await listSales(filter);
      if (id !== reqRef.current) return;
      setSales(res.data);
      setTotal(res.total);
      setTotalAmount(res.total_amount);
      if (isMobileApp()) {
        // Una consulta para toda la página: etiqueta «Devolución» en cada fila.
        const grouped: Record<number, ReturnReportRecord[]> = {};
        for (const report of await listSaleReturns(res.data.map(sale => sale.id))) {
          if (report.saleLocalId !== undefined) (grouped[report.saleLocalId] ??= []).push(report);
        }
        const edits: Record<number, SaleEditRecord[]> = {};
        for (const edit of await listSaleEdits(res.data.filter(sale => (sale.revision ?? 0) > 0).map(sale => sale.id))) {
          (edits[edit.saleId] ??= []).push(edit);
        }
        if (id === reqRef.current) { setSaleReturns(grouped); setSaleEdits(edits); }
      }
      if (!workerView) void ensureNames(res.data.map(sale => sale.customer_id));
    } catch (e) {
      if (id !== reqRef.current) return;
      setError(errorMessage(e));
    } finally {
      if (id === reqRef.current) setLoading(false);
    }
  }, [applied, page, ensureNames, workerView, stores]);

  useEffect(() => {
    load();
  }, [load]);

  const activePreset = detectPreset(applied.dateFrom, applied.dateTo, new Date());
  // Cuántos filtros además del rango de fechas hay activos (para el botón "Filtros").
  const extraFilters = [applied.status, applied.paymentMethod, applied.saleId, applied.cashSessionId, applied.customerId, applied.withReturn, applied.storeQuery.trim()]
    .filter(value => value !== '' && value !== null).length;
  const dayGroups = useMemo(() => groupSalesByDay(sales), [sales]);
  const hasAnyFilter = extraFilters > 0 || Boolean(applied.dateFrom || applied.dateTo);

  function showAll() {
    setDateFrom('');
    setDateTo('');
    setApplied((current) => ({ ...current, dateFrom: '', dateTo: '' }));
    setPage(1);
  }

  function applyFilters(e: React.FormEvent) {
    e.preventDefault();
    const saleId = saleNumber.trim() ? parseSaleNumber(saleNumber) : null;
    const sessionId = cashSessionId.trim() ? Number(cashSessionId) : null;
    if (saleNumber.trim() && saleId === null) {
      setError('Ingresa un número de venta válido');
      return;
    }
    if (cashSessionId.trim() && (!Number.isSafeInteger(sessionId) || sessionId! <= 0)) {
      setError('Ingresa un número de turno válido');
      return;
    }
    if (dateFrom && dateTo && dateFrom > dateTo) {
      reqRef.current += 1;
      setLoading(false);
      setError('La fecha inicial no puede ser posterior a la final');
      return;
    }
    setError(null);
    setApplied({
      status,
      dateFrom,
      dateTo,
      saleId,
      paymentMethod,
      cashSessionId: sessionId,
      withReturn,
      customerId: filterCustomer?.id ?? null,
      storeQuery,
    });
    setPage(1);
  }

  function clearFilters() {
    setStatus('');
    setDateFrom('');
    setDateTo('');
    setSaleNumber('');
    setPaymentMethod('');
    setCashSessionId('');
    setWithReturn(false);
    setFilterCustomer(null);
    setStoreQuery('');
    setApplied({
      status: '',
      dateFrom: '',
      dateTo: '',
      saleId: null,
      paymentMethod: '',
      cashSessionId: null,
      withReturn: false,
      customerId: null,
      storeQuery: '',
    });
    setPage(1);
  }

  function applyPreset(preset: SaleDatePreset) {
    const range = presetRange(preset, new Date());
    setDateFrom(range.from);
    setDateTo(range.to);
    setApplied((current) => ({ ...current, dateFrom: range.from, dateTo: range.to }));
    setPage(1);
  }

  async function openDetail(id: number) {
    setDetailLoading(true);
    setError(null);
    setPrintError(null);
    setPrintSuccess(false);
    setPdfError(null);
    setPdfSuccess(false);
    try {
      const detail = await getSale(id);
      setSelected(detail);
      setAssignOpen(false);
      if (!workerView) void ensureNames([detail.customer_id]);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setDetailLoading(false);
    }
  }

  function closeDetail() {
    setSelected(null);
    setEditing(false);
    setAssignOpen(false);
    setAssignNotice(null);
    setPrintError(null);
    setPrintSuccess(false);
    setPdfError(null);
    setPdfSuccess(false);
  }

  async function handlePrint(): Promise<string | { message: string; failed: boolean } | undefined> {
    if (!selected) return undefined;
    setPrinting(true);
    setPrintError(null);
    setPrintSuccess(false);
    try {
      await printSaleTicket(selected.id, true);
      setPrintSuccess(true);
      return `Copia de la venta #${selected.id} enviada a la impresora`;
    } catch (e) {
      const message = errorMessage(e);
      setPrintError(message);
      return { message, failed: true };
    } finally {
      setPrinting(false);
    }
  }

  async function handleDownloadPdf() {
    if (!selected || selected.status !== 'completed' || pdfSaving) return;
    primeFeedback();
    setPdfSaving(true);
    setPdfError(null);
    setPdfSuccess(false);
    try {
      // En el celular la venta es de una tienda de la ruta: de ahí salen cliente, celular y dirección.
      const store = stores.find(item => item.id === selected.store_id);
      const customer = selected.customer_id !== null
        ? await getCustomer(selected.customer_id)
        : store ? storeAsCustomer(store) : null;
      const invoice = createSalesHistoryInvoice(
        selected, customer, isMobileApp() ? getWorkerProfile().name : undefined,
      );
      const pdf = createWorkdayInvoicesPdf([invoice], pdfOrientation, await getSettings());
      const bytes = new Uint8Array(pdf.output('arraybuffer'));
      if (bytes.length === 0 || bytes.length > 20 * 1024 * 1024) {
        throw new Error('El PDF está vacío o supera el límite de 20 MB.');
      }
      const soldAt = new Date(selected.created_at);
      const fileName = unusedName(exportName(
        `Factura-${selected.id}`, localDay(soldAt), soldAt,
        customer?.name ?? stores.find(store => store.id === selected.store_id)?.name ?? selected.created_by,
        'pdf',
      ));
      if (isMobileApp()) {
        if (!await saveFile(fileName, pdf.output('blob'))) return;
      } else {
        const path = await save({
          defaultPath: fileName,
          filters: [{ name: 'PDF', extensions: ['pdf'] }],
        });
        if (!path) return;
        const pdfPath = /\.pdf$/i.test(path) ? path : `${path}.pdf`;
        await savePurchasePdf(pdfPath, Array.from(bytes));
      }
      setPdfSuccess(true);
      playFeedback('success');
    } catch (cause) {
      setPdfError(`No se pudo guardar la factura PDF: ${errorMessage(cause)}`);
      playFeedback('error');
    } finally {
      setPdfSaving(false);
    }
  }

  async function handleVoid() {
    if (!selected || voiding || !voidReason.trim()) return;
    primeFeedback();
    setVoiding(true);
    setError(null);
    try {
      const updated = await voidSale(selected.id, {
        target_status: voidTarget,
        reason: voidReason.trim(),
        ...actorField('performed_by'),
      });
      setSelected(updated);
      setVoidFormOpen(false);
      setVoidReason('');
      playFeedback('success');
      await load();
    } catch (e) {
      setError(errorMessage(e));
      playFeedback('error');
    } finally {
      setVoiding(false);
    }
  }

  async function handleAssign(): Promise<string | { message: string; failed: boolean } | undefined> {
    if (!selected || assigning) return undefined;
    setAssigning(true);
    setError(null);
    setAssignNotice(null);
    try {
      const updated = await assignSaleCustomer(selected.id, {
        customer_id: assignValue?.id ?? null,
        ...actorField('performed_by'),
      });
      setSelected(updated);
      void ensureNames([updated.customer_id]);
      setAssignOpen(false);
      await load();
      // El botón desaparece al guardar (se cierra el editor): el resultado y el sonido se dan aquí.
      const message = assignValue ? `Cliente asignado: ${assignValue.name}` : 'Venta dejada como consumidor final';
      setAssignNotice(message);
      playFeedback('success');
      return message;
    } catch (e) {
      const message = errorMessage(e);
      setError(message);
      return { message, failed: true };
    } finally {
      setAssigning(false);
    }
  }

  const customerLabel = (id: number | null) =>
    id === null ? 'Consumidor final' : customerNames[id] ?? `Cliente #${id}`;

  const cashToReturn = selected?.payments
    .filter((payment) => payment.method === 'cash')
    .reduce((sum, payment) => sum + payment.amount, 0) ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <div className={`sales-history-page${workerView ? ' sales-history-page--worker' : ''}`}>
      <h1>Historial de ventas</h1>

      {error && <div className="form-error">{error}</div>}

      <form
        className={`sales-history-filters${filtersOpen ? ' is-open' : ''}`}
        onSubmit={applyFilters}
      >
        <div className="sales-history-presets">
          {([['today', 'Hoy'], ['yesterday', 'Ayer'], ['week', '7 días']] as const).map(([preset, label]) => (
            <button
              key={preset}
              type="button"
              className={`btn sales-history-chip${activePreset === preset ? ' is-active' : ''}`}
              aria-pressed={activePreset === preset}
              onClick={() => applyPreset(preset)}
            >
              {label}
            </button>
          ))}
          <button
            type="button"
            className={`btn sales-history-chip${!applied.dateFrom && !applied.dateTo ? ' is-active' : ''}`}
            aria-pressed={!applied.dateFrom && !applied.dateTo}
            onClick={showAll}
          >
            Todo
          </button>
          {workerView && (
            <button
              type="button"
              className="btn mobile-filters-toggle"
              aria-expanded={filtersOpen}
              onClick={() => setFiltersOpen(open => !open)}
            >
              {filtersOpen ? 'Ocultar' : 'Filtros'}
              {!filtersOpen && extraFilters > 0 && <span className="sales-history-badge">{extraFilters}</span>}
            </button>
          )}
        </div>
        <div className="form-field">
          <label>Estado</label>
          <select className="form-input" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">Todos</option>
            <option value="completed">Completada</option>
            <option value="cancelled">Anulada</option>
            <option value="refunded">Reembolsada</option>
          </select>
        </div>
        <div className="form-field">
          <label>Desde</label>
          <input
            className="form-input"
            type="date"
            value={dateFrom}
            onChange={(e) => setDateFrom(e.target.value)}
          />
        </div>
        <div className="form-field">
          <label>Hasta</label>
          <input
            className="form-input"
            type="date"
            value={dateTo}
            onChange={(e) => setDateTo(e.target.value)}
          />
        </div>
        <div className="form-field">
          <label>N° venta</label>
          <input className="form-input" value={saleNumber} onChange={(e) => setSaleNumber(e.target.value)} placeholder="#12 o T-000012" />
        </div>
        <div className="form-field">
          <label>Método de pago</label>
          <select className="form-input" value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)}>
            <option value="">Todos</option>
            <option value="cash">Efectivo</option>
            <option value="card">Tarjeta</option>
            <option value="transfer">Transferencia</option>
          </select>
        </div>
        {isMobileApp() && (
          <div className="form-field">
            <label htmlFor="sales-history-store">Tienda</label>
            <input
              id="sales-history-store"
              className="form-input"
              type="search"
              value={storeQuery}
              onChange={(e) => setStoreQuery(e.target.value)}
              placeholder="Nombre de la tienda (sin tildes)"
            />
          </div>
        )}
        {isMobileApp() && (
          <div className="form-field">
            <label>
              <input type="checkbox" checked={withReturn} onChange={(e) => setWithReturn(e.target.checked)} />
              {' '}Con devolución o arrepentimiento
            </label>
          </div>
        )}
        {!workerView && <div className="form-field">
          <label>Turno #</label>
          <input className="form-input" type="number" min={1} value={cashSessionId} onChange={(e) => setCashSessionId(e.target.value)} />
        </div>}
        {!workerView && (
          <div className="form-field">
            <label>Cliente</label>
            <CustomerPicker value={filterCustomer} onChange={setFilterCustomer} />
          </div>
        )}
        <div className="sales-history-filter-actions">
          <button type="submit" className="btn btn-primary">Filtrar</button>
          <button type="button" className="btn" onClick={clearFilters}>Limpiar</button>
        </div>
      </form>

      <div className="sales-history-card">
        <div className="sales-history-summary" aria-live="polite">
          <div>
            <span>{workerView ? 'Mis ventas' : 'Ventas'}</span>
            <strong>{loading && sales.length === 0 ? '—' : total}</strong>
          </div>
          <div>
            <span>Vendido (completadas)</span>
            <strong>{loading && sales.length === 0 ? '—' : formatMoney(totalAmount)}</strong>
          </div>
        </div>
        {loading && sales.length === 0 ? (
          <Skeleton rows={4} label="Cargando ventas" />
        ) : sales.length === 0 ? (
          <EmptyState
            className="sales-history-empty"
            icon="🧾"
            title="No hay ventas para este filtro"
            hint={hasAnyFilter
              ? 'Prueba con otro rango de fechas o quita los filtros.'
              : 'Cuando registres una venta aparecerá aquí.'}
          >
            {hasAnyFilter && (
              <button type="button" className="btn btn-primary" onClick={clearFilters}>Quitar filtros</button>
            )}
          </EmptyState>
        ) : (
          <>
            <table className="sales-history-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Fecha</th>
                  {isMobileApp() && <th>Tienda</th>}
                  <th>Estado</th>
                  <th>Total</th>
                  {!workerView && <th>Cliente</th>}
                  {!workerView && <th>Vendedor</th>}
                </tr>
              </thead>
              <tbody>
                {dayGroups.map((group) => (
                  <React.Fragment key={group.day}>
                {workerView && (
                  <tr className="sales-history-day">
                    <td colSpan={7}>
                      <strong>{dayLabel(group.day, new Date())}</strong>
                      <span>{group.completed} {group.completed === 1 ? 'venta' : 'ventas'} · {formatMoney(group.total)}</span>
                    </td>
                  </tr>
                )}
                {group.sales.map((s) => (
                  <tr key={s.id} onClick={() => openDetail(s.id)} className="sales-history-row">
                    <td data-label="#">#{s.id}</td>
                    <td data-label="Fecha">{isMobileApp()
                      ? new Date(s.created_at).toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' })
                      : new Date(s.created_at).toLocaleString('es-CO')}</td>
                    {isMobileApp() && (
                      <td data-label="Tienda">{storeName(s.store_id)}</td>
                    )}
                    <td data-label="Estado">
                      <span className={`sales-history-status status-${s.status}`}>
                        {statusLabel[s.status]}
                      </span>
                      {deliveries.get(s.id) && (
                        <span
                          className={`sales-history-sent sales-history-sent--${DELIVERY_SHORT[deliveries.get(s.id)!] === 'Enviada ✓' ? 'ok' : 'wait'}`}
                          data-testid="delivery-tag"
                          title={DELIVERY_DETAIL[deliveries.get(s.id)!]}
                        >
                          {DELIVERY_SHORT[deliveries.get(s.id)!]}
                        </span>
                      )}
                    </td>
                    <td data-label="Total">
                      {formatMoney(s.total)}
                      {s.courtesy_reason && (
                        <span className="sales-history-courtesy">Cortesía</span>
                      )}
                      {isMobileApp() && (s.revision ?? 0) > 0 && (
                        <span className="sales-history-courtesy" data-testid="edited-tag">Editada ({s.revision})</span>
                      )}
                      {(saleReturns[s.id]?.length ?? 0) > 0 && (
                        <span className="sales-history-courtesy" data-testid="return-tag">
                          {saleReturns[s.id].every(report => report.reason === 'regret') ? 'Arrepentimiento' : 'Devolución'}
                        </span>
                      )}
                    </td>
                    {!workerView && <td>{customerLabel(s.customer_id)}</td>}
                    {!workerView && <td>{s.created_by}</td>}
                  </tr>
                ))}
                  </React.Fragment>
                ))}
              </tbody>
            </table>

            <div className="sales-history-pagination">
              <button
                className="btn"
                disabled={page <= 1 || loading}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                Anterior
              </button>
              <span>Página {page} de {totalPages}</span>
              <button
                className="btn"
                disabled={page >= totalPages || loading}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              >
                Siguiente
              </button>
            </div>
          </>
        )}
      </div>

      {editing && selected && (
        <SaleEditor
          sale={selected}
          onClose={() => setEditing(false)}
          onSaved={saved => { setSelected(saved); setEditing(false); void load(); }}
        />
      )}

      {/* Mientras se edita, el detalle no se dibuja: un solo fondo oscuro y el editor siempre encima. */}
      {(selected || detailLoading) && !editing && createPortal(
        <div className="sales-history-modal-backdrop" onClick={closeDetail}>
          <div className="sales-history-modal" onClick={(e) => e.stopPropagation()}>
            {detailLoading || !selected ? (
              <p>Cargando detalle...</p>
            ) : (
              <>
                <div className="sales-history-modal-header">
                  <h2>Venta #{selected.id}</h2>
                  <div className="sales-history-modal-actions">
                    <label className="sales-history-pdf-orientation">
                      <span>PDF</span>
                      <select
                        className="form-input"
                        aria-label="Orientación del PDF"
                        value={pdfOrientation}
                        onChange={event => setPdfOrientation(event.target.value as InvoiceOrientation)}
                        disabled={pdfSaving}
                      >
                        <option value="portrait">Vertical</option>
                        <option value="landscape">Horizontal</option>
                      </select>
                    </label>
                    <button
                      className="btn btn-primary"
                      type="button"
                      onClick={() => void handleDownloadPdf()}
                      disabled={pdfSaving || selected.status !== 'completed'}
                      title={selected.status !== 'completed' ? 'Solo se pueden generar facturas de ventas completadas' : undefined}
                    >
                      {pdfSaving ? 'Generando…' : 'Descargar factura PDF'}
                    </button>
                    {!workerView && <ActionButton
                      className="btn"
                      onAction={handlePrint}
                      disabled={printing}
                      inlineMessage={false}
                      label="Reimprimir (COPIA)"
                      pendingLabel="Imprimiendo…"
                    />}
                    {isMobileApp() && selected.status === 'completed' && blockedReason(selected) === null && !editBlock && (
                      <button className="btn" type="button" onClick={() => setEditing(true)}>Editar venta</button>
                    )}
                    <button className="btn sales-history-close" aria-label="Cerrar" onClick={closeDetail}>✕</button>
                  </div>
                </div>

                {printError && <div className="form-error">{printError}</div>}
                {printSuccess && (
                  <div className="sales-history-print-success">Ticket enviado a la impresora.</div>
                )}
                {pdfError && <div className="form-error">{pdfError}</div>}
                {pdfSuccess && (
                  <div className="sales-history-print-success">Factura PDF guardada.</div>
                )}
                {isMobileApp() && <ShareInvoiceWhatsapp sale={selected} />}
                {isMobileApp() && (selected.status === 'completed' || selected.void_reason === UNDO_REASON) && (
                  <UndoSale saleId={selected.id} onUndone={updated => { setSelected(updated); void load(); }} />
                )}
                {isMobileApp() && editBlock && selected.status === 'completed' && (
                  <p className="sales-history-meta" role="status" data-testid="edit-blocked">{editBlock}</p>
                )}

                <p className="sales-history-meta">
                  {new Date(selected.created_at).toLocaleString('es-CO')} — {statusLabel[selected.status]}
                  {!workerView && <> · Vendedor: {selected.created_by}</>}
                  {isMobileApp() && <> · Tienda: {storeName(selected.store_id)}</>}
                </p>
                {isMobileApp() && deliveries.get(selected.id) && (
                  <p className="sales-history-meta" role="status" data-testid="delivery-detail">{DELIVERY_DETAIL[deliveries.get(selected.id)!]}</p>
                )}
                {isMobileApp() && (selected.revision ?? 0) > 0 && (() => {
                  const last = saleEdits[selected.id]?.[0];
                  return (
                    <div className="sales-history-courtesy-reason" data-testid="edited-detail">
                      <strong>Editada ({selected.revision}){last ? ` · ${editStatusLabel(last)}` : ''}</strong>
                      {last?.decision === 'rejected' && (
                        <p>Edición rechazada por el administrador{last.decisionNote ? `: ${last.decisionNote}` : ''}. El cambio sigue en tu celular; corrígelo con otra edición o habla con el administrador.</p>
                      )}
                      {last?.decision === 'en_revision' && (
                        <p>El administrador la está revisando{last.decisionNote ? `: ${last.decisionNote}` : ''}.</p>
                      )}
                      {selected.original && selected.original.total !== selected.total && (
                        <p>Total: {formatMoney(selected.original.total)} → {formatMoney(selected.total)}</p>
                      )}
                    </div>
                  );
                })()}
                <div className="sales-history-customer">
                  <div className="sales-history-customer-row">
                    <span>
                      <strong>Cliente:</strong> {workerView
                        ? selected.customer_id === null ? 'Consumidor final' : 'Cliente'
                        : customerLabel(selected.customer_id)}
                    </span>
                    {!workerView && !assignOpen && (
                      <button
                        className="btn"
                        type="button"
                        onClick={() => {
                          setAssignValue(null);
                          setAssignOpen(true);
                        }}
                      >
                        {selected.customer_id === null ? 'Asignar a cliente' : 'Cambiar cliente'}
                      </button>
                    )}
                  </div>
                  {!workerView && !assignOpen && assignNotice && (
                    <p className="sales-history-meta" role="status"><span aria-hidden="true">✓ </span>{assignNotice}</p>
                  )}
                  {!workerView && assignOpen && (
                    <div className="sales-history-customer-edit">
                      <CustomerPicker
                        value={assignValue}
                        onChange={setAssignValue}
                        disabled={assigning}
                      />
                      <p className="sales-history-meta">
                        Solo cambia el cliente de la venta; no afecta importes, stock ni caja.
                        {selected.customer_id !== null &&
                          ' Sin elegir cliente, la venta quedará como consumidor final.'}
                      </p>
                      <div className="sales-history-modal-actions">
                        <ActionButton
                          className="btn btn-primary"
                          onAction={handleAssign}
                          disabled={
                            assigning ||
                            (assignValue === null && selected.customer_id === null)
                          }
                          inlineMessage={false}
                          label={assignValue ? 'Guardar cliente' : 'Dejar sin cliente'}
                          pendingLabel="Guardando…"
                        />
                        <button
                          className="btn"
                          type="button"
                          onClick={() => setAssignOpen(false)}
                          disabled={assigning}
                        >
                          Cancelar
                        </button>
                      </div>
                    </div>
                  )}
                </div>
                {!workerView && (selected.status === 'completed' ? (
                  <div className="sales-history-void-actions">
                    {!voidFormOpen ? (
                      <button
                        className="btn btn-danger"
                        type="button"
                        onClick={() => {
                          setVoidTarget('cancelled');
                          setVoidReason('');
                          setVoidFormOpen(true);
                        }}
                      >
                        Anular / devolver
                      </button>
                    ) : (
                      <div className="sales-history-void-form">
                        <div className="form-field">
                          <label htmlFor="sale-void-target">Operación</label>
                          <select
                            id="sale-void-target"
                            className="form-input"
                            value={voidTarget}
                            onChange={(event) =>
                              setVoidTarget(event.target.value as VoidSaleDto['target_status'])
                            }
                            disabled={voiding}
                          >
                            <option value="cancelled">Anulación</option>
                            <option value="refunded">Devolución</option>
                          </select>
                        </div>
                        <div className="form-field">
                          <label htmlFor="sale-void-reason">Motivo</label>
                          <textarea
                            id="sale-void-reason"
                            className="form-input"
                            maxLength={200}
                            value={voidReason}
                            onChange={(event) => setVoidReason(event.target.value)}
                            disabled={voiding}
                          />
                        </div>
                        <p className="sales-history-void-notice">
                          {cashToReturn > 0
                            ? `Se repondrá el stock y se devolverán ${formatMoney(cashToReturn)} en efectivo del turno actual.`
                            : 'Se repondrá el stock. Esta venta no tiene efectivo que devolver.'}
                        </p>
                        <div className="sales-history-modal-actions">
                          <button
                            className="btn btn-danger"
                            type="button"
                            onClick={() => void handleVoid()}
                            disabled={voiding || !voidReason.trim()}
                          >
                            {voiding ? 'Procesando...' : 'Confirmar'}
                          </button>
                          <button
                            className="btn"
                            type="button"
                            onClick={() => setVoidFormOpen(false)}
                            disabled={voiding}
                          >
                            Cancelar
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="sales-history-void-details">
                    <strong>{statusLabel[selected.status]}</strong>
                    <span>Motivo: {selected.void_reason ?? '—'}</span>
                    <span>
                      Fecha: {selected.voided_at
                        ? new Date(selected.voided_at).toLocaleString('es-CO')
                        : '—'}
                    </span>
                    <span>Operador: {selected.voided_by ?? '—'}</span>
                  </div>
                ))}
                {selected.courtesy_reason && (
                  <div className="sales-history-courtesy-reason">
                    <strong>Venta de cortesía</strong>
                    <p>Motivo: {selected.courtesy_reason}</p>
                  </div>
                )}

                <table className="sales-history-table sales-history-items">
                  <thead>
                    <tr>
                      <th>Variante</th>
                      <th>Cant.</th>
                      <th>Precio unit.</th>
                      <th>Desc.</th>
                      <th>Subtotal</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selected.items.map((item) => (
                      <tr key={item.id}>
                        <td data-label="Variante">
                          {selected.item_names.find((name) => name.item_id === item.id)?.product_name ??
                            `#${item.variant_id}`}
                          {(() => {
                            const name = selected.item_names.find((entry) => entry.item_id === item.id);
                            const attrs = name?.attributes ?? {};
                            const text = Object.entries(attrs)
                              .map(([key, value]) => `${key}: ${String(value)}`)
                              .join(', ');
                            return text ? <div className="sales-history-meta">{text}</div> : null;
                          })()}
                        </td>
                        <td data-label="Cant.">{item.qty_milli !== undefined && item.qty_milli !== null ? formatQty(item.qty_milli) : item.quantity}</td>
                        <td data-label="Precio unit.">{formatMoney(item.unit_price)}</td>
                        <td data-label="Desc.">{formatMoney(item.discount)}</td>
                        <td data-label="Subtotal">{formatMoney(item.subtotal)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>

                <div className="sales-history-totals">
                  <div><span>Subtotal (bruto)</span><span>{formatMoney(selected.subtotal)}</span></div>
                  <div><span>Descuento total</span><span>{formatMoney(selected.discount)}</span></div>
                  {selected.cash_received !== null && (
                    <>
                      <div>
                        <span>Efectivo recibido</span>
                        <span>{formatMoney(selected.cash_received)}</span>
                      </div>
                      <div>
                        <span>Cambio</span>
                        <span>
                          {selected.change_given === null
                            ? '—'
                            : formatMoney(selected.change_given)}
                        </span>
                      </div>
                    </>
                  )}
                  <div className="sales-history-total-final">
                    <span>Total</span><span>{formatMoney(selected.total)}</span>
                  </div>
                </div>

                <h3>Pagos</h3>
                {collectionLabel(selected) && (
                  <p className="sales-history-collection" data-testid="collection-label">Cobro: {collectionLabel(selected)}</p>
                )}
                <ul className="sales-history-payments">
                  {paymentLines(selected).length === 0 ? (
                    <li>Sin pagos</li>
                  ) : (
                    paymentLines(selected).map((line) => (
                      <li key={line.key}>
                        {line.label} — {formatMoney(line.amount)}
                      </li>
                    ))
                  )}
                </ul>

                {isMobileApp() && (saleReturns[selected.id]?.length ?? 0) > 0 && (
                  <>
                    <h3>Devoluciones y arrepentimientos</h3>
                    <ul className="sales-history-payments" aria-label="Devoluciones de la venta">
                      {saleReturns[selected.id].map((report) => (
                        <li key={report.id}>
                          {RETURN_REASON_LABEL[report.reason]} · {report.items.map(item => `${item.quantity} × ${item.name}`).join(', ')}
                          {' · '}{longDate(report.reportDate)} · <strong>{validationLabel(report)}</strong>
                        </li>
                      ))}
                    </ul>
                  </>
                )}

                {selected.notes && (
                  <p className="sales-history-notes">Notas: {selected.notes}</p>
                )}
              </>
            )}
          </div>
        </div>,
        // Fuera de .mobile-layout__main: ese contenedor (container-type) vuelve su "bloque contenedor" a todo
        // `position: fixed` y la ventana quedaba recortada/sin alcanzar sus botones en vertical.
        document.body,
      )}
    </div>
  );
}