import type { WorkdayExport, WorkdaySale } from '../types/workforce';

// Facturas de jornada sin dependencias de PDF: se pueden importar en
// cualquier pantalla sin cargar jsPDF.

export type InvoiceOrientation = 'portrait' | 'landscape';

export interface WorkdayInvoice {
  workday: WorkdayExport;
  sale: WorkdaySale;
  /** Lo devuelto después de la venta: la factura lo muestra y resta del total. */
  returned?: { value: number; lines: { name: string; quantity: number; value: number }[] } | null;
}

export function collectWorkdayInvoices(workdays: WorkdayExport[]): WorkdayInvoice[] {
  return workdays.flatMap(workday =>
    workday.sales
      .filter(sale => sale.status === 'completed')
      .map(sale => ({ workday, sale })),
  ).sort((a, b) => a.sale.created_at.localeCompare(b.sale.created_at));
}

export function filterWorkdayInvoicesByDate(invoices: WorkdayInvoice[], date: string | null): WorkdayInvoice[] {
  if (!date) return invoices;
  return invoices.filter(invoice => invoice.workday.shift.opened_at.slice(0, 10) === date);
}
