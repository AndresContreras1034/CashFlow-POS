import { describe, expect, it } from 'vitest';
import type { SaleDetail } from '../types';
import { buildInvoiceText, buildWhatsappUrl, INVALID_PHONE_MESSAGE, parsePhoneInput, parseStorePhone } from './whatsappShare';
import { formatMoney } from './format';

const sale = {
  id: 42, store_id: 'S1', customer_id: null, subtotal: 2750000, tax: 0, discount: 50000, total: 2700000, status: 'completed',
  created_by: 'Ana', created_at: '2026-12-23T19:30:00.000Z', paid_amount: 1000000, credit: { id: 'c1', amount: 1700000 }, payment_mode: 'mixed',
  items: [
    { id: 1, sale_id: 42, variant_id: 7, quantity: 3, unit_price: 500000, unit_cost: 0, discount: 100000, tax: 0, subtotal: 1400000 },
    { id: 2, sale_id: 42, variant_id: 8, quantity: 2, qty_milli: 1500, unit_price: 900000, unit_cost: 0, discount: 0, tax: 0, subtotal: 1350000 },
  ],
  payments: [{ id: 1, sale_id: 42, method: 'cash', amount: 1000000 }],
  item_names: [{ item_id: 1, product_name: 'Gomitas', sku: null, attributes: {} }, { item_id: 2, product_name: 'Arroz', sku: null, attributes: {} }],
} as unknown as SaleDetail;

describe('parsePhoneInput', () => {
  it.each([
    ['3142802480', '573142802480'], ['+57 314 280 2480', '573142802480'], ['(314) 280-2480', '573142802480'], ['314-280-2480', '573142802480'],
  ])('%s', (raw, phone) => expect(parsePhoneInput(raw)).toEqual({ ok: true, phone, stored: `+${phone}` }));
  it.each(['', '123', '2142802480', 'abc', '601 281 2480'])('inválido «%s»', raw => {
    expect(parsePhoneInput(raw)).toEqual({ ok: false, error: INVALID_PHONE_MESSAGE });
  });
});

describe('buildInvoiceText', () => {
  const text = buildInvoiceText(sale, { storeName: 'Tienda Ana', business: 'Mundo de Sabores' });
  it('trae número, fecha de Bogotá, tienda y negocio', () => {
    expect(text).toContain('Mundo de Sabores · Factura #42');
    expect(text).toContain('Fecha: 23/12/2026 14:30');
    expect(text).toContain('Tienda: Tienda Ana');
  });
  it('cada línea con cantidad × precio y su subtotal, con descuento de línea y cantidad fraccionaria', () => {
    expect(text).toContain(`Gomitas: 3 × ${formatMoney(500000)} = ${formatMoney(1400000)}`);
    expect(text).toContain(`Descuento de la línea: -${formatMoney(100000)}`);
    expect(text).toContain(`Arroz: 1,5 × ${formatMoney(900000)} = ${formatMoney(1350000)}`);
  });
  it('descuento, total, pagado, fiado y saldo salen de los importes guardados', () => {
    expect(text).toContain(`Subtotal: ${formatMoney(2750000)}`);
    expect(text).toContain(`Descuento: -${formatMoney(50000)}`);
    expect(text).toContain(`TOTAL: ${formatMoney(2700000)}`);
    expect(text).toContain(`Pagado: ${formatMoney(1000000)}`);
    expect(text).toContain(`Fiado: ${formatMoney(1700000)}`);
    expect(text).toContain(`Saldo pendiente: ${formatMoney(1700000)}`);
  });
  it('sin fiado no aparece fiado ni saldo', () => {
    const paid = buildInvoiceText({ ...sale, credit: null, paid_amount: 2700000 } as SaleDetail);
    expect(paid).not.toMatch(/Fiado|Saldo/);
    expect(paid).toContain(`Pagado: ${formatMoney(2700000)}`);
  });
  it('el enlace wa.me queda codificado y sin saltos de línea crudos', () => {
    const url = buildWhatsappUrl('573142802480', text);
    expect(url.startsWith('https://wa.me/573142802480?text=')).toBe(true);
    expect(url).not.toMatch(/[\s\n]/);
    expect(decodeURIComponent(url.split('?text=')[1])).toBe(text);
  });
});

describe('parseStorePhone', () => {
  it('acepta el fijo al crear la tienda', () => {
    expect(parseStorePhone('601 281 2480')).toEqual({ ok: true, phone: '576012812480', stored: '+576012812480' });
  });
});
