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
