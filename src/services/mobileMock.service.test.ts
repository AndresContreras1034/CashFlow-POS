import { beforeEach, describe, expect, it } from 'vitest';
import {
  createMobileMockSale,
  getMobileMockSale,
  getMobileDemoSalesExport,
  getMobileMockVariant,
  listMobileMockSales,
  resetMobileMockState,
  searchMobileMockVariants,
  voidMobileMockSale,
} from './mobileMock.service';

describe('mobile demo service', () => {
  beforeEach(() => {
    resetMobileMockState();
  });

  it('exports seeded workday sales and resets demo checkout state', () => {
    expect(listMobileMockSales().total).toBeGreaterThan(0);
    const variant = searchMobileMockVariants('Galletas')[0];
    expect(variant).toBeDefined();
    const originalStock = variant.stock;
    const saleInput = {
      idempotency_key: 'mobile-demo-sale',
      items: [{ variant_id: variant.id, quantity: 1 }],
      payments: [{ method: 'cash' as const, amount: variant.price }],
      cash_received: variant.price,
    };

    const sale = createMobileMockSale(saleInput);
    expect(createMobileMockSale(saleInput).id).toBe(sale.id);
    expect(getMobileMockVariant(variant.id).stock).toBe(originalStock - 1);

    const exported = getMobileDemoSalesExport();
    const exportedSale = exported.sales[exported.sales.length - 1];
    expect(exported.schema_version).toBe(1);
    expect(exported.worker.id).toBe('w1');
    expect(exportedSale.status).toBe('completed');
    expect(exportedSale.items[0].barcode).toBe(variant.barcode);
    expect(exported.summary?.sales_count).toBe(
      exported.sales.filter(item => item.status === 'completed').length,
    );

    resetMobileMockState();
    expect(getMobileMockVariant(variant.id).stock).toBe(originalStock);
    expect(getMobileDemoSalesExport().sales).toHaveLength(14);
  });

  it('lists, opens, and voids mock sales while restoring inventory', () => {
    const variant = searchMobileMockVariants('Galletas')[0];
    const originalStock = variant.stock;
    const sale = createMobileMockSale({
      items: [{ variant_id: variant.id, quantity: 1 }],
      payments: [{ method: 'cash', amount: variant.price }],
    });

    const result = listMobileMockSales({
      sale_id: sale.id,
      customer_id: null,
      page: 1,
      page_size: 10,
    });
    expect(result.total).toBe(1);
    expect(result.total_amount).toBe(sale.total);
    expect(result.data[0].id).toBe(sale.id);
    expect(getMobileMockSale(sale.id).items).toHaveLength(1);

    const voided = voidMobileMockSale(sale.id, {
      target_status: 'cancelled',
      reason: 'Prueba demo',
    });
    expect(voided.status).toBe('cancelled');
    expect(listMobileMockSales({ status: 'cancelled' }).total_amount).toBe(0);
    expect(getMobileMockVariant(variant.id).stock).toBe(originalStock);
  });

  it('limits a worker history to that worker and its own totals', () => {
    const andres = listMobileMockSales({ created_by: 'Andrés Rojas', page_size: 100 });
    const laura = listMobileMockSales({ created_by: 'Laura Méndez', page_size: 100 });

    expect(andres.total).toBeGreaterThan(0);
    expect(andres.data.every(sale => sale.created_by === 'Andrés Rojas')).toBe(true);
    expect(laura.total).toBeGreaterThan(0);
    expect(laura.data.every(sale => sale.created_by === 'Laura Méndez')).toBe(true);
    expect(andres.total_amount).toBe(
      andres.data
        .filter(sale => sale.status === 'completed')
        .reduce((sum, sale) => sum + sale.total, 0),
    );
    expect(andres.total).not.toBe(listMobileMockSales().total);
  });
});
