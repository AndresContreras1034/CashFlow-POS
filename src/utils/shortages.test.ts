import { describe, expect, it } from 'vitest';
import { daysSince, orderLines, sinceLabel } from './shortages';
import type { ShortageItem } from '../types/suppliers';

const item = (id: number, recommended: number): ShortageItem => ({
  variant_id: id, product_name: `p${id}`, brand: null, attributes: {}, sku: null, barcode: null,
  category_name: 'c', stock: -5, owed: 5, negative_since: null, sold_7d: 0, sold_prev_7d: 0,
  sold_window: 0, trend: 'steady', on_order: 0, order_list_ids: [], recommended,
  unit_cost: null, supplier_id: null, supplier_name: null,
});

describe('shortages', () => {
  it('cuenta días y los escribe en español', () => {
    const now = new Date('2026-12-20T12:00:00Z');
    expect(daysSince('2026-12-20T08:00:00Z', now)).toBe(0);
    expect(daysSince('2026-12-10T12:00:00Z', now)).toBe(10);
    expect(daysSince('2027-01-01T00:00:00Z', now)).toBe(0);
    expect(daysSince(null, now)).toBeNull();
    expect(sinceLabel(0)).toBe('hoy');
    expect(sinceLabel(1)).toBe('hace 1 día');
    expect(sinceLabel(4)).toBe('hace 4 días');
    expect(sinceLabel(null)).toBe('—');
  });

  it('arma el pedido solo con lo elegido y cantidades válidas', () => {
    const items = [item(1, 10), item(2, 0), item(3, 7)];
    const lines = orderLines(items, new Set([1, 2, 3]), { 3: 4.9 });
    expect(lines).toEqual([
      { variant_id: 1, quantity: 10 },
      { variant_id: 3, quantity: 4 },
    ]);
    expect(orderLines(items, new Set([1]), { 1: 200_000 })).toEqual([]);
    expect(orderLines(items, new Set(), {})).toEqual([]);
  });
});
