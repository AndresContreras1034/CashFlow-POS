import { describe, expect, it } from 'vitest';
import { MOCK_INITIAL_WORKDAYS } from './testing/workdayFixtures';
import {
  collectWorkdayInvoices,
  createWorkdayInvoicesPdf,
  filterWorkdayInvoicesByDate,
  invoiceFileName,
} from './workdayInvoicePdf';

describe('workday invoice PDF', () => {
  it('creates one invoice page per completed sale in both orientations', () => {
    const invoices = collectWorkdayInvoices(MOCK_INITIAL_WORKDAYS);
    expect(invoices).toHaveLength(28);

    for (const orientation of ['portrait', 'landscape'] as const) {
      const pdf = createWorkdayInvoicesPdf(invoices, orientation);
      expect(pdf.internal.pages.length - 1).toBe(invoices.length);
      expect(new Uint8Array(pdf.output('arraybuffer')).length).toBeGreaterThan(0);
    }
  });

  it('cleans file names before downloading', () => {
    expect(invoiceFileName(' factura/A: 001? ')).toBe('factura-A--001-');
    expect(invoiceFileName('  ')).toBe('facturas');
  });

  it('filters invoices by the workday date', () => {
    const invoices = collectWorkdayInvoices(MOCK_INITIAL_WORKDAYS);
    const selectedDay = filterWorkdayInvoicesByDate(invoices, '2026-12-06');
    expect(selectedDay).toHaveLength(28);
    expect(selectedDay.every(invoice => invoice.workday.shift.opened_at.startsWith('2026-12-06'))).toBe(true);
    expect(filterWorkdayInvoicesByDate(invoices, null)).toEqual(invoices);
  });
});
