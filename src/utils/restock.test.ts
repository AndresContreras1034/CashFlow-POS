import { describe, expect, it } from 'vitest';
import type { LowStockItemDto } from '../types';
import { summarizeRestock } from './restock';

const item = (stock: number): LowStockItemDto => ({
  variant_id: stock,
  product_name: 'x',
  attributes: {},
  stock,
  stock_min: 5,
  stock_status: stock <= 0 ? 'out_of_stock' : 'low',
});

describe('summarizeRestock', () => {
  it('no devuelve nada cuando no hay productos por reponer', () => {
    expect(summarizeRestock([])).toBeNull();
  });

  it('separa negativos, en cero y bajo el mínimo sin contar dos veces', () => {
    expect(summarizeRestock([item(-2), item(0), item(3), item(5)])).toEqual({
      total: 4,
      negative: 1,
      zero: 1,
      low: 2,
    });
  });
});
