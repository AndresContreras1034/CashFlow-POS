import { useEffect, useState, useCallback, useRef } from 'react';
import { ActionSpinner, ActionStatus } from '../../components/ui/ActionButton';
import { useAction } from '../../hooks/useAction';
import { useImportTick } from '../../hooks/useImportTick';
import { todayInTimeZone } from '../../utils/debts';
import { fileName } from '../../utils/fileNames';
import { save } from '@tauri-apps/plugin-dialog';
import type { Sale, SaleDetail, SaleFilterDto, SaleMarkFilter, SaleMarks, SaleStatus, VoidSaleDto } from '../../types';
import { listSales, getSale, voidSale, assignSaleCustomer } from '../../services/sales.service';
import { CustomerPicker, type CustomerRef } from '../../components/customers/CustomerPicker';
import { getCustomer, getCustomerNames } from '../../services/customers.service';
import { printSaleTicket } from '../../services/billing.service';
import { savePurchasePdf } from '../../services/purchases.service';
import { formatMoney } from '../../utils/format';
import { actorField } from '../../utils/preferences';
import { parseSaleNumber, presetRange, type SaleDatePreset } from '../../utils/salesFilters';
import { errorMessage } from '../../utils/audit';
import type { InvoiceOrientation } from '../../utils/workdayInvoices';
import { useSettings } from '../../context/AppContext';
import { createSalesHistoryInvoice } from '../../utils/salesHistoryInvoice';
import { loadSaleReturned, type SaleReturned } from '../../utils/saleReturned';
import { UNSPECIFIED_PAYMENT_LABEL, paidAndCreditSummary } from '../../utils/salePayments';
import { MARK_FILTER_OPTIONS, marksBySale, saleBadges } from '../../utils/saleMarks';
import { SaleChangesCard } from '../../components/sales/SaleChangesCard';
import { SaleReturnsSection } from '../../components/sales/SaleReturnsSection';
import './SalesHistory.css';
import { EmptyState } from '../../components/ui/EmptyState';
import { Skeleton } from '../../components/ui/Skeleton';

const statusLabel: Record<SaleStatus, string> = {
  completed: 'Completada',
  cancelled: 'Anulada',
  refunded: 'Reembolsada',
};

const paymentMethodLabel: Record<string, string> = {
  cash: 'Efectivo',
  card: 'Tarjeta',
  transfer: 'Transferencia',
};

export default function SalesHistory() {
  const { settings } = useSettings();
  const [sales, setSales] = useState<Sale[]>([]);
  const [marks, setMarks] = useState<Map<number, SaleMarks>>(new Map());
  const [total, setTotal] = useState(0);
  const [totalAmount, setTotalAmount] = useState(0);
  const [page, setPage] = useState(1);
  const pageSize = 20;

  const [status, setStatus] = useState<string>('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [saleNumber, setSaleNumber] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('');
  const [mark, setMark] = useState<'' | SaleMarkFilter>('');
  const [filterCustomer, setFilterCustomer] = useState<CustomerRef | null>(null);
  const [applied, setApplied] = useState({
    status: '', dateFrom: '', dateTo: '', saleId: null as number | null,
    paymentMethod: '',
    mark: '' as '' | SaleMarkFilter,
    customerId: null as number | null,
  });
  const reqRef = useRef(0);
  const [customerNames, setCustomerNames] = useState<Record<number, string>>({});

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selected, setSelected] = useState<SaleDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const [printing, setPrinting] = useState(false);
  const [printError, setPrintError] = useState<string | null>(null);
  const [printSuccess, setPrintSuccess] = useState(false);
  const [pdfSaving, setPdfSaving] = useState(false);
  const [returned, setReturned] = useState<SaleReturned | null>(null);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [pdfSuccess, setPdfSuccess] = useState(false);
  const [pdfOrientation, setPdfOrientation] = useState<InvoiceOrientation>('portrait');
  const [voidFormOpen, setVoidFormOpen] = useState(false);
  const [voidTarget, setVoidTarget] = useState<VoidSaleDto['target_status']>('cancelled');
  const [voidReason, setVoidReason] = useState('');
  const [voiding, setVoiding] = useState(false);
  const voidAct = useAction();
  const [assignOpen, setAssignOpen] = useState(false);
  const [assignValue, setAssignValue] = useState<CustomerRef | null>(null);
  const [assigning, setAssigning] = useState(false);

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
        date_from: applied.dateFrom || null,
        date_to: applied.dateTo || null,
        sale_id: applied.saleId,
        payment_method: applied.paymentMethod || null,
        mark: applied.mark || null,
        customer_id: applied.customerId,
        page,
        page_size: pageSize,
      };
      const res = await listSales(filter);
      if (id !== reqRef.current) return;
      setSales(res.data);
      setMarks(marksBySale(res.marks));
      setTotal(res.total);
      setTotalAmount(res.total_amount);
      void ensureNames(res.data.map(sale => sale.customer_id));
    } catch (e) {
      if (id !== reqRef.current) return;
      setError(String(e));
    } finally {
      if (id === reqRef.current) setLoading(false);
    }
  }, [applied, page, ensureNames]);

  const importTick = useImportTick();
  useEffect(() => {
    load();
  }, [load, importTick]);

  function applyFilters(e: React.FormEvent) {
    e.preventDefault();
    const saleId = saleNumber.trim() ? parseSaleNumber(saleNumber) : null;
    if (saleNumber.trim() && saleId === null) {
      setError('Ingresa un número de venta válido');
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
      mark,
      customerId: filterCustomer?.id ?? null,
    });
    setPage(1);
  }

  function clearFilters() {
    setStatus('');
    setDateFrom('');
    setDateTo('');
    setSaleNumber('');
    setPaymentMethod('');
    setMark('');
    setFilterCustomer(null);
    setApplied({
      status: '',
      dateFrom: '',
      dateTo: '',
      saleId: null,
      paymentMethod: '',
      mark: '',
      customerId: null,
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
      void ensureNames([detail.customer_id]);
    } catch (e) {
      setError(String(e));
    } finally {
      setDetailLoading(false);
    }
  }

  function closeDetail() {
    setSelected(null);
    setAssignOpen(false);
    setPrintError(null);
    setPrintSuccess(false);
    setPdfError(null);
    setPdfSuccess(false);
  }

  const selectedId = selected?.id;
  useEffect(() => {
    let live = true;
    setReturned(null);
    if (selectedId === undefined) return;
    // Si falla, la sección de devoluciones de abajo ya muestra el motivo.
    loadSaleReturned(selectedId).then(data => { if (live) setReturned(data); }).catch(() => undefined);
    return () => { live = false; };
  }, [selectedId]);

  async function handlePrint() {
    if (!selected) return;
    setPrinting(true);
    setPrintError(null);
    setPrintSuccess(false);
    try {
      await printSaleTicket(selected.id, true);
      setPrintSuccess(true);
    } catch (e) {
      setPrintError(String(e));
    } finally {
      setPrinting(false);
    }
  }

  async function handleDownloadPdf() {
    if (!selected || selected.status !== 'completed' || pdfSaving) return;
    setPdfSaving(true);
    setPdfError(null);
    setPdfSuccess(false);
    try {
      const customer = selected.customer_id === null
        ? null
        : await getCustomer(selected.customer_id);
      const invoice = createSalesHistoryInvoice(selected, customer, await loadSaleReturned(selected.id));
      const { createWorkdayInvoicesPdf } = await import('../../utils/workdayInvoicePdf');
      const pdf = createWorkdayInvoicesPdf([invoice], pdfOrientation, settings);
      const bytes = new Uint8Array(pdf.output('arraybuffer'));
      if (bytes.length === 0 || bytes.length > 20 * 1024 * 1024) {
        throw new Error('El PDF está vacío o supera el límite de 20 MB.');
      }
      const path = await save({
        defaultPath: fileName(
          'Factura', todayInTimeZone(settings?.timezone ?? 'America/Bogota', new Date(selected.created_at)), 'pdf',
          customer?.name ?? 'Consumidor final', String(selected.id),
        ),
        filters: [{ name: 'PDF', extensions: ['pdf'] }],
      });
      if (!path) return;
      const pdfPath = /\.pdf$/i.test(path) ? path : `${path}.pdf`;
      await savePurchasePdf(pdfPath, Array.from(bytes));
      setPdfSuccess(true);
    } catch (cause) {
      setPdfError(`No se pudo guardar la factura PDF: ${errorMessage(cause)}`);
    } finally {
      setPdfSaving(false);
    }
  }

  async function handleVoid() {
    if (!selected || voiding || !voidReason.trim()) return;
    setVoiding(true);
    setError(null);
    const refund = voidTarget === 'refunded';
    try {
      await voidAct.run(async () => {
        const updated = await voidSale(selected.id, {
          target_status: voidTarget,
          reason: voidReason.trim(),
          ...actorField('performed_by'),
        });
        setSelected(updated);
        setVoidFormOpen(false);
        setVoidReason('');
        await load();
        return refund ? `Venta #${updated.id} devuelta: stock repuesto` : `Venta #${updated.id} anulada: stock repuesto`;
      }, { errorPrefix: refund ? 'No se pudo registrar la devolución' : 'No se pudo anular la venta' });
    } finally {
      setVoiding(false);
    }
  }

  async function handleAssign() {
    if (!selected || assigning) return;
    setAssigning(true);
    setError(null);
    try {
      const updated = await assignSaleCustomer(selected.id, {
        customer_id: assignValue?.id ?? null,
        ...actorField('performed_by'),
      });
      setSelected(updated);
      void ensureNames([updated.customer_id]);
      setAssignOpen(false);
      await load();
    } catch (e) {
      setError(String(e));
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
    <div className="sales-history-page">
      <h1>Historial de ventas</h1>

      {error && <div className="form-error">{error}</div>}

      <form className="sales-history-filters" onSubmit={applyFilters}>
        <div className="sales-history-presets">
          <button type="button" className="btn" onClick={() => applyPreset('today')}>Hoy</button>
          <button type="button" className="btn" onClick={() => applyPreset('yesterday')}>Ayer</button>
          <button type="button" className="btn" onClick={() => applyPreset('week')}>7 días</button>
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
        <div className="form-field">
          <label>Etiqueta</label>
          <select className="form-input" value={mark} onChange={(e) => setMark(e.target.value as '' | SaleMarkFilter)}>
            {MARK_FILTER_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </div>
        <div className="form-field">
          <label>Cliente</label>
          <CustomerPicker value={filterCustomer} onChange={setFilterCustomer} />
        </div>
        <div className="sales-history-filter-actions">
          <button type="submit" className="btn btn-primary">Filtrar</button>
          <button type="button" className="btn" onClick={clearFilters}>Limpiar</button>
        </div>
      </form>

      <div className="sales-history-card">
        <p className="sales-history-meta">
          {total} ventas · Total completadas: {formatMoney(totalAmount)}
        </p>
        {loading ? (
          <Skeleton label="Cargando ventas" rows={6} />
        ) : sales.length === 0 ? (
          <EmptyState icon="🧾" title="No hay ventas para estos filtros." text="Amplía el rango de fechas o quita algún filtro." />
        ) : (
          <>
            <table className="sales-history-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Fecha</th>
                  <th>Estado</th>
                  <th>Total</th>
                  <th>Cliente</th>
                  <th>Vendedor</th>
                </tr>
              </thead>
              <tbody>
                {sales.map((s) => (
                  <tr key={s.id} onClick={() => openDetail(s.id)} className="sales-history-row">
                    <td>
                      #{s.id}
                      {saleBadges(marks.get(s.id)).map(badge => (
                        <span key={badge.key} className={`sales-history-badge sales-history-badge--${badge.tone}`} title={badge.title}>
                          {badge.label}
                        </span>
                      ))}
                    </td>
                    <td>{new Date(s.created_at).toLocaleString('es-CO')}</td>
                    <td>
                      <span className={`sales-history-status status-${s.status}`}>
                        {statusLabel[s.status]}
                      </span>
                    </td>
                    <td>
                      {formatMoney(s.total)}
                      {s.courtesy_reason && (
                        <span className="sales-history-courtesy">Cortesía</span>
                      )}
                    </td>
                    <td>{customerLabel(s.customer_id)}</td>
                    <td>{s.created_by}</td>
                  </tr>
                ))}
              </tbody>
            </table>

            <div className="sales-history-pagination">
              <button
                className="btn"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                Anterior
              </button>
              <span>Página {page} de {totalPages}</span>
              <button
                className="btn"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              >
                Siguiente
              </button>
            </div>
          </>
        )}
      </div>

      {(selected || detailLoading) && (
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
                    <button
                      className="btn"
                      type="button"
                      onClick={handlePrint}
                      disabled={printing}
                    >
                      {printing ? 'Imprimiendo…' : 'Reimprimir (COPIA)'}
                    </button>
                    <button className="btn" onClick={closeDetail}>✕</button>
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

                <p className="sales-history-meta">
                  {new Date(selected.created_at).toLocaleString('es-CO')} — {statusLabel[selected.status]}
                  {' · '}Vendedor: {selected.created_by}
                </p>
                <div className="sales-history-customer">
                  <div className="sales-history-customer-row">
                    <span>
                      <strong>Cliente:</strong> {customerLabel(selected.customer_id)}
                    </span>
                    {!assignOpen && (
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
                  {assignOpen && (
                    <div className="sales-history-customer-edit">
                      <CustomerPicker
                        value={assignValue}
                        onChange={setAssignValue}
                        disabled={assigning}
                      />
                      <p className="sales-history-meta">
                        Solo cambia el cliente de la venta; no afecta importes ni stock.
                        {selected.customer_id !== null &&
                          ' Sin elegir cliente, la venta quedará como consumidor final.'}
                      </p>
                      <div className="sales-history-modal-actions">
                        <button
                          className="btn btn-primary"
                          type="button"
                          onClick={() => void handleAssign()}
                          disabled={
                            assigning ||
                            (assignValue === null && selected.customer_id === null)
                          }
                        >
                          {assigning
                            ? 'Guardando…'
                            : assignValue
                              ? 'Guardar cliente'
                              : 'Dejar sin cliente'}
                        </button>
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
                {selected.status === 'completed' ? (
                  <div className="sales-history-void-actions">
                    <ActionStatus state={voidAct.state} message={voidAct.message} banner />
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
                            ? `Se repondrá el stock y se devolverán ${formatMoney(cashToReturn)} en efectivo.`
                            : 'Se repondrá el stock. Esta venta no tiene efectivo que devolver.'}
                        </p>
                        <div className="sales-history-modal-actions">
                          <button
                            className="btn btn-danger action-btn"
                            type="button"
                            onClick={() => void handleVoid()}
                            disabled={voiding || !voidReason.trim()}
                            aria-busy={voiding}
                          >
                            {voiding && <ActionSpinner />}
                            <span>{voiding ? 'Procesando...' : 'Confirmar'}</span>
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
                )}
                {selected.courtesy_reason && (
                  <div className="sales-history-courtesy-reason">
                    <strong>Venta de cortesía</strong>
                    <p>Motivo: {selected.courtesy_reason}</p>
                  </div>
                )}

                <table className="sales-history-table">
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
                        <td>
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
                        <td>
                          {item.quantity}
                          {returned?.byItem[item.id] ? <div className="sales-history-returned">devuelto {returned.byItem[item.id]}</div> : null}
                        </td>
                        <td>{formatMoney(item.unit_price)}</td>
                        <td>{formatMoney(item.discount)}</td>
                        <td>{formatMoney(item.subtotal)}</td>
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
                  {returned && (
                    <>
                      <div className="sales-history-returned"><span>Devuelto</span><span>-{formatMoney(returned.value)}</span></div>
                      <div className="sales-history-total-final">
                        <span>Total final</span><span>{formatMoney(selected.total - returned.value)}</span>
                      </div>
                    </>
                  )}
                </div>

                <h3>Pagos</h3>
                <ul className="sales-history-payments">
                  {selected.payments.length === 0 ? (
                    <li>Sin pagos</li>
                  ) : (
                    selected.payments.map((p) => (
                      <li key={p.id}>
                        {selected.undeclared_payment_ids?.includes(p.id)
                          ? UNSPECIFIED_PAYMENT_LABEL
                          : paymentMethodLabel[p.method] ?? p.method} — {formatMoney(p.amount)}
                      </li>
                    ))
                  )}
                </ul>
                {paidAndCreditSummary(selected, formatMoney) && (
                  <p className="sales-history-credit">
                    <strong>{paidAndCreditSummary(selected, formatMoney)}</strong>
                  </p>
                )}

                {selected.notes && (
                  <p className="sales-history-notes">Notas: {selected.notes}</p>
                )}

                <SaleChangesCard saleId={selected.id} />
                <SaleReturnsSection saleId={selected.id} />
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}