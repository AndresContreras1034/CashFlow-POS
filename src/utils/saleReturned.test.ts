import { describe, expect, it } from 'vitest';
import type { ReturnDetail } from '../types/returns';
import { summarizeReturns } from './saleReturned';

const back = (status: string, quantity: number) => ({
  status, total_value: quantity * 100, items: [{ sale_item_id: 1, product_name: 'Lego', quantity, value: quantity * 100 }],
}) as unknown as ReturnDetail;

describe('summarizeReturns', () => {
  it('suma solo las devoluciones vigentes', () => {
    const total = summarizeReturns([back('confirmed', 1), back('voided', 5), back('confirmed', 2)]);
    expect(total?.byItem).toEqual({ 1: 3 });
    expect(total?.value).toBe(300);
  });
  it('sin devoluciones no hay nada que mostrar', () => {
    expect(summarizeReturns([back('voided', 1)])).toBeNull();
  });
});
