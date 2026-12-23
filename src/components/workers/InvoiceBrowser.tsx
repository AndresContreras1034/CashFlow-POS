import { useEffect, useMemo, useState } from 'react';
import { formatMoney } from '../../utils/format';
import { clockTime } from '../../utils/workday';
import {
  INVOICE_PAGE_SIZE, INVOICE_PAYMENT_FILTERS, filterInvoicesByPayment, invoiceCreditOf, invoiceCustomerName, searchInvoices,
  type InvoicePaymentFilter,
} from '../../utils/invoiceSearch';
import type { WorkdayInvoice } from '../../utils/workdayInvoices';
import './InvoiceBrowser.css';

interface ViewProps {
  invoices: WorkdayInvoice[];
  query: string;
  /** Cuántas facturas se muestran (25 y «Mostrar más»). */
  limit: number;
  filter?: InvoicePaymentFilter;
  /** Mostrar la columna del vendedor (cuando se ve a todo el equipo). */
  showWorker: boolean;
  busy?: boolean;
  onQuery: (query: string) => void;
  onMore: () => void;
  onFilter?: (filter: InvoicePaymentFilter) => void;
  onPdf?: (invoice: WorkdayInvoice) => void;
}

/** Lista pura (sin estado) para poder probarla. */
export function InvoiceBrowserView({ invoices, query, limit, filter = 'all', showWorker, busy = false, onQuery, onMore, onFilter, onPdf }: ViewProps) {
  const found = useMemo(() => searchInvoices(filterInvoicesByPayment(invoices, filter), query), [invoices, query, filter]);
  const shown = found.slice(0, limit);
  const searching = query.trim() !== '' || filter !== 'all';
  return (
    <div className="invoice-browser">
      <label className="invoice-browser__search">
        <span>Buscar factura</span>
        <input
          type="search"
          className="form-input"
          placeholder="Tienda, número de factura o vendedor"
          value={query}
          onChange={event => onQuery(event.target.value)}
        />
      </label>
      <label className="invoice-browser__search">
        <span>Forma de cobro</span>
        <select className="form-input" value={filter} onChange={event => onFilter?.(event.target.value as InvoicePaymentFilter)}>
          {INVOICE_PAYMENT_FILTERS.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
        </select>
      </label>
      <p className="invoice-browser__count" role="status" aria-live="polite">
        {invoices.length === 0
          ? 'No hay facturas este día.'
          : found.length === 0
            ? 'Ninguna factura coincide con esa búsqueda o filtro.'
            : searching
              ? `${found.length.toLocaleString('es-CO')} de ${invoices.length.toLocaleString('es-CO')} facturas coinciden.`
              : `${invoices.length.toLocaleString('es-CO')} ${invoices.length === 1 ? 'factura' : 'facturas'}.`}
      </p>
      {found.length > 0 && (
        <div className="sales-table-wrap">
          <table className="sales-table">
            <thead>
              <tr><th>Hora</th><th>Cliente</th>{showWorker && <th>Vendedor</th>}<th>Factura</th><th>Total</th><th>Fiado</th><th><span className="sales-hidden">PDF</span></th></tr>
            </thead>
            <tbody>
              {shown.map(document => (
                <tr key={`${document.workday.shift.id}-${document.sale.id}`}>
                  <td>{clockTime(document.sale.created_at)}</td>
                  <td><strong>{invoiceCustomerName(document)}</strong></td>
                  {showWorker && <td>{document.workday.worker.name}</td>}
                  <td className="sales-muted">{document.sale.invoice}</td>
                  <td><strong>{formatMoney(document.sale.total)}</strong></td>
                  <td className="sales-muted">{invoiceCreditOf(document) > 0 ? formatMoney(invoiceCreditOf(document)) : '—'}</td>
                  <td>
                    {onPdf && (
                      <button type="button" className="workers-link-button" disabled={busy} aria-label={`PDF de la factura ${document.sale.invoice}`} onClick={() => onPdf(document)}>PDF</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {found.length > shown.length && (
        <nav className="invoice-browser__pages" aria-label="Más facturas">
          <span>Mostrando {shown.length.toLocaleString('es-CO')} de {found.length.toLocaleString('es-CO')}</span>
          <button type="button" className="workers-button" onClick={onMore}>
            Mostrar {Math.min(INVOICE_PAGE_SIZE, found.length - shown.length).toLocaleString('es-CO')} más
          </button>
        </nav>
      )}
    </div>
  );
}

/** Facturas del día con buscador (tienda, número, vendedor), filtro de cobro/fiado y 25 + «Mostrar más». */
export function InvoiceBrowser({ invoices, showWorker, busy, onPdf }: Pick<ViewProps, 'invoices' | 'showWorker' | 'busy' | 'onPdf'>) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<InvoicePaymentFilter>('all');
  const [limit, setLimit] = useState(INVOICE_PAGE_SIZE);
  // Otro día u otro vendedor: se empieza de nuevo.
  useEffect(() => { setLimit(INVOICE_PAGE_SIZE); }, [invoices]);
  return (
    <InvoiceBrowserView
      invoices={invoices} query={query} limit={limit} filter={filter} showWorker={showWorker} busy={busy} onPdf={onPdf}
      onQuery={value => { setQuery(value); setLimit(INVOICE_PAGE_SIZE); }}
      onFilter={value => { setFilter(value); setLimit(INVOICE_PAGE_SIZE); }}
      onMore={() => setLimit(value => value + INVOICE_PAGE_SIZE)}
    />
  );
}
