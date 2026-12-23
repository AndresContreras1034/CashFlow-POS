import type { WorkdayInvoice } from './workdayInvoices';

/** Facturas por página en la lista del día (ADM-08). */
export const INVOICE_PAGE_SIZE = 25;

/** Cliente de la factura: el de la visita, el registrado en la calle o «Consumidor final». */
export const invoiceCustomerName = ({ workday, sale }: WorkdayInvoice): string =>
  workday.visits.find(visit => visit.id === sale.visit_id)?.customer_name
  ?? workday.customers_registered.find(customer => customer.key === sale.customer_key)?.name
  ?? 'Consumidor final';

const normalize = (text: string): string =>
  text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

/**
 * Busca por tienda, número de factura o vendedor. Cada palabra escrita debe aparecer en alguno de
 * los tres (sin importar tildes ni mayúsculas): «anapoima ana» encuentra la tienda de Anapoima de Ana.
 */
export function searchInvoices(invoices: readonly WorkdayInvoice[], query: string): WorkdayInvoice[] {
  const words = normalize(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...invoices];
  return invoices.filter(invoice => {
    const haystack = normalize(`${invoiceCustomerName(invoice)} ${invoice.sale.invoice} ${invoice.workday.worker.name}`);
    return words.every(word => haystack.includes(word));
  });
}

export type InvoicePaymentFilter = 'all' | 'credit' | 'paid' | 'cash' | 'transfer' | 'card';

export const INVOICE_PAYMENT_FILTERS: { id: InvoicePaymentFilter; label: string }[] = [
  { id: 'all', label: 'Todas' },
  { id: 'credit', label: 'Con fiado' },
  { id: 'paid', label: 'Sin fiado (contado)' },
  { id: 'cash', label: 'Efectivo' },
  { id: 'transfer', label: 'Transferencia' },
  { id: 'card', label: 'Tarjeta' },
];

/** Lo fiado de la factura (creditSales de su jornada con el mismo saleId); solo lectura, no cambia totales. */
export const invoiceCreditOf = ({ workday, sale }: WorkdayInvoice): number =>
  (workday.creditSales ?? []).filter(credit => credit.saleId === sale.id).reduce((sum, credit) => sum + credit.amount, 0);

/** Filtra por forma de cobro: fiado, contado o método (una mixta aparece en cada método que usó). */
export function filterInvoicesByPayment(invoices: readonly WorkdayInvoice[], filter: InvoicePaymentFilter): WorkdayInvoice[] {
  switch (filter) {
    case 'all': return [...invoices];
    case 'credit': return invoices.filter(invoice => invoiceCreditOf(invoice) > 0);
    case 'paid': return invoices.filter(invoice => invoiceCreditOf(invoice) === 0);
    default: return invoices.filter(invoice => invoice.sale.payments.some(payment => payment.method === filter && payment.declared !== false && payment.amount > 0));
  }
}

export interface Page<T> {
  items: T[];
  page: number;
  totalPages: number;
  total: number;
  /** Posición (1-based) de la primera y la última mostradas; 0 si no hay. */
  from: number;
  to: number;
}

/** Página `page` (se corrige si queda fuera de rango, p. ej. tras filtrar). */
export function paginate<T>(items: readonly T[], page: number, pageSize: number): Page<T> {
  const totalPages = Math.max(1, Math.ceil(items.length / pageSize));
  const current = Math.min(Math.max(1, Math.trunc(page) || 1), totalPages);
  const start = (current - 1) * pageSize;
  const slice = items.slice(start, start + pageSize);
  return {
    items: slice, page: current, totalPages, total: items.length,
    from: slice.length === 0 ? 0 : start + 1, to: start + slice.length,
  };
}
