import { describe, expect, it } from 'vitest';
import { MOCK_INITIAL_WORKDAYS } from './testing/workdayFixtures';
import {
  collectWorkdayInvoices,
  createWorkdayInvoicesPdf,
  filterWorkdayInvoicesByDate,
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

  it('prints the business name and the order phones, and nothing made up', () => {
    const invoices = collectWorkdayInvoices(MOCK_INITIAL_WORKDAYS).slice(0, 1);
    const content = (settings?: Parameters<typeof createWorkdayInvoicesPdf>[2]) =>
      (createWorkdayInvoicesPdf(invoices, 'portrait', settings).internal.pages[1] as unknown as string[]).join('\n');

    const filled = content({ business_name: ' Dulces  La Mesa ', address: '  Carrera 7 # 12-34,\nLa Mesa ', phone: ' 601 000 0000 ' });
    expect(filled).toContain('(Dulces La Mesa) Tj');
    // Factura simple: sin la dirección del negocio ni documentos.
    expect(filled).not.toMatch(/Carrera|CIUDAD|CC:|NIT/);
    // Los teléfonos de pedidos de la distribuidora, no el de Ajustes.
    expect(filled).toContain('(3222600191 - 3118550045) Tj');
    expect(filled).not.toContain('601 000');
    for (const empty of [undefined, null, '   ']) {
      const text = content({ business_name: 'Negocio', address: empty, phone: empty });
      expect(text).toContain('(3222600191 - 3118550045)');
    }
    expect(content()).not.toMatch(/Mundo/);
  });

  it('filters invoices by the workday date', () => {
    const invoices = collectWorkdayInvoices(MOCK_INITIAL_WORKDAYS);
    const selectedDay = filterWorkdayInvoicesByDate(invoices, '2026-12-06');
    expect(selectedDay).toHaveLength(28);
    expect(selectedDay.every(invoice => invoice.workday.shift.opened_at.startsWith('2026-12-06'))).toBe(true);
    expect(filterWorkdayInvoicesByDate(invoices, null)).toEqual(invoices);
  });
});
