import { describe, expect, it, vi } from 'vitest';
import type { CustomerOverview, SaleDetail } from '../types';
import { createSalesHistoryInvoice } from './salesHistoryInvoice';
import { createWorkdayInvoicesPdf } from './workdayInvoicePdf';
import {
  buildInvoiceMessage, buildWhatsappUrl, normalizeWhatsappPhone, shareInvoiceViaWhatsapp, whatsappResultMessage,
} from './whatsappShare';
import { isAllowedContactUrl } from './callPanel';

describe('normalizeWhatsappPhone', () => {
  it.each([
    ['3142802480', '573142802480'],
    ['314 280 2480', '573142802480'],
    ['314-280-2480', '573142802480'],
    ['(314) 280-2480', '573142802480'],
    ['+57 314 280 2480', '573142802480'],
    ['+573142802480', '573142802480'],
    ['573142802480', '573142802480'],
    ['0057 314 280 2480', '573142802480'],
    ['  3142802480  ', '573142802480'],
    ['+1 305 555 0100', '13055550100'],
    ['0044 20 7946 0958', '442079460958'],
  ])('%s → %s', (raw, expected) => expect(normalizeWhatsappPhone(raw)).toBe(expected));

  it.each([
    ['7 dígitos (fijo)', '281 2480'],
    ['fijo con indicativo 60', '601 281 2480'],
    ['vacío', ''],
    ['solo espacios', '   '],
    ['muy largo', '3142802480314280248031428024803142802480'],
    ['15+ dígitos con +', '+1234567890123456'],
    ['10 dígitos que no empiezan por 3', '2142802480'],
    ['sin + y extranjero', '13055550100'],
    ['letras', '314abc2480'],
    ['+57 con fijo', '+57 601 281 2480'],
  ])('inválido: %s', (_n, raw) => expect(normalizeWhatsappPhone(raw)).toBeNull());

  it('null y undefined', () => {
    expect(normalizeWhatsappPhone(null)).toBeNull();
    expect(normalizeWhatsappPhone(undefined)).toBeNull();
  });
});

describe('enlace y mensaje', () => {
  it('el enlace con número lo acepta la lista de enlaces permitidos', () => {
    const url = buildWhatsappUrl('573142802480', 'Hola, factura #1 por $ 5.000');
    expect(url.startsWith('https://wa.me/573142802480?text=')).toBe(true);
    expect(isAllowedContactUrl(url)).toBe(true);
    expect(url).not.toMatch(/\s/);
  });
  it('sin número abre WhatsApp para elegir contacto', () => {
    expect(buildWhatsappUrl(null, 'x')).toBe('https://wa.me/?text=x');
  });
  it('saludo con y sin nombre', () => {
    expect(buildInvoiceMessage('Ana', 7, '$ 1.000')).toMatch(/^Hola Ana,/);
    expect(buildInvoiceMessage(null, 7, '$ 1.000')).toMatch(/^Hola, /);
  });
});

describe('shareInvoiceViaWhatsapp', () => {
  const pdf = new Blob(['x']);
  const input = (rawPhone: string | null) => ({ fileName: 'F.pdf', pdf, rawPhone, message: 'hola' });
  const deps = (saved = true, openFails = false) => ({
    saveFile: vi.fn().mockResolvedValue(saved),
    openUrl: vi.fn(openFails ? () => Promise.reject(new Error('sin WhatsApp')) : () => Promise.resolve()),
  });

  it('guarda el PDF y abre el chat del cliente', async () => {
    const d = deps();
    const r = await shareInvoiceViaWhatsapp(input('314 280 2480'), d);
    expect(r.status).toBe('opened-to-number');
    expect(d.saveFile).toHaveBeenCalledWith('F.pdf', pdf);
    expect(d.openUrl).toHaveBeenCalledWith('https://wa.me/573142802480?text=hola');
    expect(d.saveFile.mock.invocationCallOrder[0]).toBeLessThan(d.openUrl.mock.invocationCallOrder[0]);
  });
  it.each([null, '', '281 2480'])('sin teléfono válido (%s): guarda, abre sin destinatario y avisa', async phone => {
    const d = deps();
    const r = await shareInvoiceViaWhatsapp(input(phone), d);
    expect(r.status).toBe('opened-no-number');
    expect(d.openUrl).toHaveBeenCalledWith('https://wa.me/?text=hola');
    expect(whatsappResultMessage(r)).toMatchObject({ ok: false });
    expect(whatsappResultMessage(r)?.text).toMatch(/no tiene un celular válido/);
  });
  it('si cancela el selector no abre WhatsApp', async () => {
    const d = deps(false);
    const r = await shareInvoiceViaWhatsapp(input('3142802480'), d);
    expect(r.status).toBe('cancelled');
    expect(d.openUrl).not.toHaveBeenCalled();
    expect(whatsappResultMessage(r)).toBeNull();
  });
  it('si WhatsApp no abre, el PDF queda guardado y se dice', async () => {
    const r = await shareInvoiceViaWhatsapp(input('3142802480'), deps(true, true));
    expect(r.status).toBe('saved-open-failed');
    expect(whatsappResultMessage(r)?.text).toMatch(/quedó guardada.*sin WhatsApp/);
  });
  it('si guardar falla, el error sube (no se abre WhatsApp)', async () => {
    const d = deps();
    d.saveFile.mockRejectedValue(new Error('disco'));
    await expect(shareInvoiceViaWhatsapp(input('3142802480'), d)).rejects.toThrow('disco');
    expect(d.openUrl).not.toHaveBeenCalled();
  });
});

describe('PDF de ventas fiada / mixta / editada / cliente sin teléfono', () => {
  const base: SaleDetail = {
    id: 1, customer_id: 12, subtotal: 150000, tax: 0, discount: 0, total: 150000, status: 'completed',
    notes: null, courtesy_reason: null, cash_received: null, change_given: null, created_by: 'Ana',
    created_at: '2026-12-06T09:30:00-05:00', voided_at: null, void_reason: null, voided_by: null,
    items: [{ id: 1, sale_id: 1, variant_id: 5, quantity: 3, unit_price: 50000, unit_cost: null, discount: 0, tax: 0, subtotal: 150000 }],
    payments: [],
    item_names: [{ item_id: 1, product_name: 'Galleta', sku: 'G1', attributes: {} }],
  };
  const customer = { id: 12, name: 'Tienda Luz', document_type: null, document_number: null, phone: null,
    email: null, address: 'Calle 1', notes: null, is_active: true, created_by: 'Ana',
    created_at: '2026-12-01T10:00:00-05:00', updated_at: '', sales_count: 0, total_spent: 0, last_purchase_at: null } as CustomerOverview;
  const variants: [string, SaleDetail][] = [
    ['fiada', { ...base, payment_mode: 'credit', paid_amount: 0, credit: { id: 'c1', amount: 150000 } }],
    ['mixta', { ...base, payment_mode: 'mixed', paid_amount: 100000,
      payments: [{ id: 1, sale_id: 1, method: 'cash', amount: 100000 }], credit: { id: 'c1', amount: 50000 } }],
    ['editada', { ...base, revision: 2, edited_at: '2026-12-07T08:00:00-05:00',
      payments: [{ id: 1, sale_id: 1, method: 'cash', amount: 150000 }] }],
  ];
  it.each(variants)('genera un PDF con contenido: %s', (_n, sale) => {
    const invoice = createSalesHistoryInvoice(sale, customer, 'Ana');
    const blob = createWorkdayInvoicesPdf([invoice], 'portrait', {}).output('blob');
    expect(blob.size).toBeGreaterThan(500);
  });
  it('cliente sin teléfono: el PDF se genera y el número queda inválido', () => {
    const invoice = createSalesHistoryInvoice(base, customer, 'Ana');
    expect(createWorkdayInvoicesPdf([invoice], 'portrait', {}).output('blob').size).toBeGreaterThan(500);
    expect(normalizeWhatsappPhone(customer.phone)).toBeNull();
  });
});
