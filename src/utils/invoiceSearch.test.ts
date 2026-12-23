import { describe, expect, it } from 'vitest';
import { filterInvoicesByPayment, invoiceCreditOf, invoiceCustomerName, INVOICE_PAGE_SIZE, paginate, searchInvoices } from './invoiceSearch';
import type { WorkdayInvoice } from './workdayInvoices';

const make = (id: number, worker: string, store: string | null, invoice: string): WorkdayInvoice => ({
  workday: {
    worker: { id: worker, name: worker }, shift: { id: `s-${worker}` },
    visits: store ? [{ id: `v${id}`, customer_name: store }] : [],
    customers_registered: [],
  },
  sale: { id, invoice, visit_id: store ? `v${id}` : null, customer_key: 'k', created_at: '2026-12-22T10:00:00', total: 1000 },
} as unknown as WorkdayInvoice);

const all = [
  make(1, 'Ana Pérez', 'Tienda La Esperanza', 'W1-001'),
  make(2, 'Ana Pérez', 'D1 Anapoima', 'W1-002'),
  make(3, 'Luis Gómez', 'Tienda La Esperanza', 'W2-017'),
  make(4, 'Luis Gómez', null, 'W2-018'),
];

describe('buscar facturas del día', () => {
  it('sin texto devuelve todas', () => expect(searchInvoices(all, '  ')).toHaveLength(4));
  it('por tienda, sin importar tildes ni mayúsculas', () => {
    expect(searchInvoices(all, 'esperanza').map(i => i.sale.id)).toEqual([1, 3]);
    expect(searchInvoices(all, 'LA ESPERANZA').map(i => i.sale.id)).toEqual([1, 3]);
  });
  it('por número de factura', () => expect(searchInvoices(all, 'w2-017').map(i => i.sale.id)).toEqual([3]));
  it('por vendedor, con tildes', () => {
    expect(searchInvoices(all, 'perez').map(i => i.sale.id)).toEqual([1, 2]);
    expect(searchInvoices(all, 'gómez').map(i => i.sale.id)).toEqual([3, 4]);
  });
  it('varias palabras: todas deben aparecer', () => {
    expect(searchInvoices(all, 'esperanza luis').map(i => i.sale.id)).toEqual([3]);
    expect(searchInvoices(all, 'esperanza zzz')).toEqual([]);
  });
  it('sin tienda dice «Consumidor final» y también se encuentra así', () => {
    expect(invoiceCustomerName(all[3])).toBe('Consumidor final');
    expect(searchInvoices(all, 'consumidor').map(i => i.sale.id)).toEqual([4]);
  });
});

describe('paginar', () => {
  const rows = Array.from({ length: 60 }, (_, i) => i + 1);
  it('páginas de 25: 25 + 25 + 10', () => {
    expect(INVOICE_PAGE_SIZE).toBe(25);
    expect(paginate(rows, 1, 25)).toMatchObject({ totalPages: 3, from: 1, to: 25, total: 60 });
    expect(paginate(rows, 3, 25)).toMatchObject({ page: 3, from: 51, to: 60 });
    expect(paginate(rows, 3, 25).items).toHaveLength(10);
  });
  it('una página fuera de rango se corrige (tras filtrar)', () => {
    expect(paginate(rows, 9, 25).page).toBe(3);
    expect(paginate(rows, 0, 25).page).toBe(1);
    expect(paginate(rows, Number.NaN, 25).page).toBe(1);
  });
  it('vacío: una página, nada que mostrar', () => {
    expect(paginate([], 1, 25)).toMatchObject({ totalPages: 1, from: 0, to: 0, total: 0, items: [] });
  });
});

describe('filtro por forma de cobro', () => {
  const inv = (id: string, method: 'cash' | 'card', credit = 0) => ({
    workday: { creditSales: credit ? [{ id: 'c', saleId: id, amount: credit }] : [], visits: [], customers_registered: [], worker: { id: 'w', name: 'A' } },
    sale: { id, invoice: id, visit_id: null, customer_key: null, payments: [{ method, amount: 100 }] },
  } as unknown as WorkdayInvoice);
  const list = [inv('1', 'cash'), inv('2', 'card', 50), inv('3', 'cash', 20)];
  it('fiado, contado y método', () => {
    expect(filterInvoicesByPayment(list, 'credit').map(i => i.sale.id)).toEqual(['2', '3']);
    expect(filterInvoicesByPayment(list, 'paid').map(i => i.sale.id)).toEqual(['1']);
    expect(filterInvoicesByPayment(list, 'cash').map(i => i.sale.id)).toEqual(['1', '3']);
    expect(filterInvoicesByPayment(list, 'all')).toHaveLength(3);
    expect(invoiceCreditOf(list[1])).toBe(50);
  });
});
