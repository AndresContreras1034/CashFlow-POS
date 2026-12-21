import { describe, expect, it } from 'vitest';
import type { CustomerOverview, SaleDetail } from '../types';
import { createSalesHistoryInvoice } from './salesHistoryInvoice';

const sale: SaleDetail = {
  id: 905,
  customer_id: 12,
  subtotal: 900000,
  tax: 0,
  discount: 0,
  total: 900000,
  status: 'completed',
  notes: 'Entregar en recepción.',
  courtesy_reason: null,
  cash_received: null,
  change_given: null,
  created_by: 'Katalina',
  created_at: '2026-12-06T09:30:00-05:00',
  voided_at: null,
  void_reason: null,
  voided_by: null,
  items: [{
    id: 1,
    sale_id: 905,
    variant_id: 77,
    quantity: 2,
    unit_price: 450000,
    unit_cost: null,
    discount: 0,
    tax: 0,
    subtotal: 900000,
  }],
  payments: [{ id: 1, sale_id: 905, method: 'cash', amount: 900000 }],
  item_names: [{
    item_id: 1,
    product_name: 'Gaseosa 1.5 L',
    sku: '7700000000012',
    attributes: { presentación: 'PET' },
  }],
};

const customer: CustomerOverview = {
  id: 12,
  name: 'Hotel San Lorenzo',
  document_type: 'NIT',
  document_number: '900123456-7',
  phone: '3142802480',
  email: null,
  address: 'Calle 3 # 2-08, Mesitas, Cundinamarca',
  latitude: null,
  longitude: null,
  notes: null,
  is_active: true,
  created_by: 'Katalina',
  created_at: '2026-12-01T10:00:00-05:00',
  updated_at: '2026-12-01T10:00:00-05:00',
  sales_count: 1,
  total_spent: 900000,
  last_purchase_at: '2026-12-06T09:30:00-05:00',
};

describe('sales history invoice adapter', () => {
  it('maps a completed database sale and customer into the invoice template', () => {
    const invoice = createSalesHistoryInvoice(sale, customer);

    expect(invoice.workday.worker.name).toBe('Katalina');
    expect(invoice.workday.customers_registered[0]).toMatchObject({
      name: 'Hotel San Lorenzo',
      document_type: 'NIT',
      document_number: '900123456-7',
      phone: '3142802480',
    });
    expect(invoice.sale).toMatchObject({
      invoice: '905',
      total: 900000,
      observations: 'Entregar en recepción.',
      items: [{
        barcode: '7700000000012',
        name: 'Gaseosa 1.5 L · presentación: PET',
        quantity: 2,
      }],
    });
  });

  it('supports a sale without an assigned customer', () => {
    const invoice = createSalesHistoryInvoice({ ...sale, customer_id: null }, null);
    expect(invoice.workday.customers_registered).toEqual([]);
    expect(invoice.sale.customer_key).toBeNull();
  });
});
