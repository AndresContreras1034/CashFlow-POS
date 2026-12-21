import { describe, expect, it } from 'vitest';
import type { LowStockItemDto } from '../types';
import { summarizeNegativeStock } from './negativeStock';

const item = (name: string, stock: number, attributes: Record<string, string> = {}): LowStockItemDto => ({
  variant_id: 1,
  product_name: name,
  attributes,
  stock,
  stock_min: 2,
  stock_status: stock <= 0 ? 'out_of_stock' : 'low',
});

describe('summarizeNegativeStock', () => {
  it('no avisa si nada está por debajo de cero', () => {
    expect(summarizeNegativeStock([item('Arroz', 0), item('Sal', 3)])).toBeNull();
  });

  it('ordena del más negativo al menos y nombra la variante', () => {
    const result = summarizeNegativeStock([
      item('Arroz', -1),
      item('Gaseosa', -7, { sabor: 'cola' }),
      item('Sal', 4),
    ]);
    expect(result?.count).toBe(2);
    expect(result?.names).toEqual(['Gaseosa (cola): -7', 'Arroz: -1']);
    expect(result?.more).toBe(0);
  });

  it('limita los nombres y cuenta el resto', () => {
    const many = Array.from({ length: 8 }, (_, i) => item(`P${i}`, -(i + 1)));
    const result = summarizeNegativeStock(many, 5);
    expect(result?.names).toHaveLength(5);
    expect(result?.more).toBe(3);
  });
});
