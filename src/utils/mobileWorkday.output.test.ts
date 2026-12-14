import { describe, expect, it } from 'vitest';
import type { SaleDetail } from '../types';
import { buildMobileWorkdays, type MobileSale } from './mobileWorkday';
import type { RouteStore } from './routeStores';
import type { WorkerStoreReport } from './workerStoreReports';

const sale = (id: number, createdAt: string, storeId: string | null, status = 'completed'): MobileSale => ({
  sale: {
    id, store_id: storeId, customer_id: null, subtotal: 1000, tax: 0, discount: 100, total: 900,
    status, notes: null, courtesy_reason: null, cash_received: null, change_given: null,
    created_by: 'Andrés', created_at: createdAt, voided_at: null, void_reason: null, voided_by: null,
    items: [{ id: 1, sale_id: id, variant_id: 7, quantity: 1, unit_price: 1000, unit_cost: 0, discount: 100, tax: 0, subtotal: 900 }],
    payments: [{ id: 1, sale_id: id, method: 'cash', amount: 900 }],
    item_names: [{ item_id: 1, product_name: 'Gomitas', sku: null, attributes: {} }],
  } as SaleDetail,
  barcodes: { 7: '7700000000043' },
});

const store = (id: string): RouteStore => ({
  id, name: `Tienda ${id}`, address: 'Calle 1', municipality: 'Bogotá', coordinates: [4.6, -74.08],
});

const report = (storeId: string, date: string): WorkerStoreReport => ({
  worker_id: 'w1', store_id: storeId, report_date: date, outcome: 'closed', no_sale_reason: null,
  sales_total: 0, notes: '  cerrada  ', submitted_at: `${date}T16:00:00.000Z`,
});

describe('salida de buildMobileWorkdays', () => {
  it('no cambia con varios días desordenados, visitas sin venta y tiendas nuevas', () => {
    const workdays = buildMobileWorkdays({
      worker: { id: 'w1', name: 'Andrés', role: 'Vendedor de ruta' },
      // Desordenadas a propósito; la de las 03:00 UTC cae el día anterior en Bogotá.
      sales: [
        sale(5, '2026-12-09T14:00:00.000Z', 'store-nueva'),
        sale(4, '2026-12-08T15:00:00.000Z', 'b'),
        sale(3, '2026-12-08T03:00:00.000Z', 'a'),
        sale(2, '2026-12-07T16:00:00.000Z', null),
        sale(1, '2026-12-07T15:00:00.000Z', 'a', 'cancelled'),
      ],
      reports: [report('b', '2026-12-10'), report('a', '2026-12-07'), report('b', '2026-12-08')],
      stores: [store('a'), store('b'), store('store-nueva')],
      now: new Date('2026-12-13T20:00:00.000Z'),
    });
    expect(workdays.map(w => w.sales.map(s => s.id.split('-').pop()))).toEqual([['3', '2', '1'], ['4'], ['5'], []]);
    expect(workdays).toMatchSnapshot();
  });
});
