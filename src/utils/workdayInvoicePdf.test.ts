import { describe, expect, it } from 'vitest';
import { MOCK_INITIAL_WORKDAYS } from '../test/fixtures';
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

  it('imprime el negocio y los teléfonos de pedidos', () => {
    const [invoice] = collectWorkdayInvoices(MOCK_INITIAL_WORKDAYS);
    // El PDF va sin comprimir en la salida de texto de cada página.
    const text = (business?: { business_name?: string; phone?: string | null }) =>
      (createWorkdayInvoicesPdf([invoice], 'portrait', business).internal.pages[1] as unknown as string[]).join('\n');
    const configured = text({ business_name: 'Dulcería Ejemplo', phone: '601 000 0000' });
    // Arriba van los teléfonos de pedidos, no el de Ajustes.
    expect(configured).toContain('(3222600191 - 3118550045)');
    expect(configured).not.toContain('601 000');
    expect(configured).not.toContain('(Mundo de Sabores)');
    for (const missing of [undefined, { phone: null }, { phone: '  ' }]) {
      expect(text(missing)).toContain('(3222600191 - 3118550045)');
      expect(text(missing)).toContain('(Mundo de Sabores)');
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
