import { useEffect, useMemo, useState } from 'react';
import { formatMoney } from '../../utils/format';
import { clockTime } from '../../utils/workday';
import { INVOICE_PAGE_SIZE, invoiceCustomerName, paginate, searchInvoices } from '../../utils/invoiceSearch';
import type { WorkdayInvoice } from '../../utils/workdayInvoices';
import './InvoiceBrowser.css';

interface ViewProps {
  invoices: WorkdayInvoice[];
  query: string;
  page: number;
  /** Mostrar la columna del vendedor (cuando se ve a todo el equipo). */
  showWorker: boolean;
  busy?: boolean;
  onQuery: (query: string) => void;
  onPage: (page: number) => void;
  onPdf?: (invoice: WorkdayInvoice) => void;
}

/** Lista pura (sin estado) para poder probarla. */
export function InvoiceBrowserView({ invoices, query, page, showWorker, busy = false, onQuery, onPage, onPdf }: ViewProps) {
  const found = useMemo(() => searchInvoices(invoices, query), [invoices, query]);
  const view = paginate(found, page, INVOICE_PAGE_SIZE);
  const searching = query.trim() !== '';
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
      <p className="invoice-browser__count" role="status" aria-live="polite">
        {invoices.length === 0
          ? 'No hay facturas este día.'
          : found.length === 0
            ? 'Ninguna factura coincide con esa búsqueda.'
            : searching
              ? `${found.length.toLocaleString('es-CO')} de ${invoices.length.toLocaleString('es-CO')} facturas coinciden.`
              : `${invoices.length.toLocaleString('es-CO')} ${invoices.length === 1 ? 'factura' : 'facturas'}.`}
      </p>
      {found.length > 0 && (
        <div className="sales-table-wrap">
          <table className="sales-table">
            <thead>
              <tr><th>Hora</th><th>Cliente</th>{showWorker && <th>Vendedor</th>}<th>Factura</th><th>Total</th><th><span className="sales-hidden">PDF</span></th></tr>
            </thead>
            <tbody>
              {view.items.map(document => (
                <tr key={`${document.workday.shift.id}-${document.sale.id}`}>
                  <td>{clockTime(document.sale.created_at)}</td>
                  <td><strong>{invoiceCustomerName(document)}</strong></td>
                  {showWorker && <td>{document.workday.worker.name}</td>}
                  <td className="sales-muted">{document.sale.invoice}</td>
                  <td><strong>{formatMoney(document.sale.total)}</strong></td>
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
      {view.totalPages > 1 && (
        <nav className="invoice-browser__pages" aria-label="Páginas de facturas">
          <button type="button" className="workers-button" disabled={view.page <= 1} onClick={() => onPage(view.page - 1)}>Anterior</button>
          <span>Mostrando {view.from}–{view.to} de {view.total.toLocaleString('es-CO')} · página {view.page} de {view.totalPages}</span>
          <button type="button" className="workers-button" disabled={view.page >= view.totalPages} onClick={() => onPage(view.page + 1)}>Siguiente</button>
        </nav>
      )}
    </div>
  );
}

/** Facturas del día con buscador (tienda, número, vendedor) y páginas de 25. */
export function InvoiceBrowser({ invoices, showWorker, busy, onPdf }: Pick<ViewProps, 'invoices' | 'showWorker' | 'busy' | 'onPdf'>) {
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  // Otro día u otro vendedor: se empieza de nuevo.
  useEffect(() => { setPage(1); }, [invoices]);
  return (
    <InvoiceBrowserView
      invoices={invoices} query={query} page={page} showWorker={showWorker} busy={busy} onPdf={onPdf}
      onQuery={value => { setQuery(value); setPage(1); }} onPage={setPage}
    />
  );
}
