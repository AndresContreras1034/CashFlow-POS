import type { LowStockItemDto } from '../types';

export interface RestockSummary {
  /** Todo lo que está en el mínimo o por debajo. */
  total: number;
  negative: number;
  zero: number;
  /** Con existencias, pero en el mínimo o por debajo. */
  low: number;
}

/** Reparte lo que hay por reponer según su gravedad; `null` si no hay nada. */
export function summarizeRestock(items: LowStockItemDto[]): RestockSummary | null {
  if (items.length === 0) return null;
  const negative = items.filter(item => item.stock < 0).length;
  const zero = items.filter(item => item.stock === 0).length;
  return { total: items.length, negative, zero, low: items.length - negative - zero };
}
