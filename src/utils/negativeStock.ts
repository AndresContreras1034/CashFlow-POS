import type { LowStockItemDto } from '../types';

export interface NegativeStockSummary {
  count: number;
  /** Los primeros `max`, del más negativo al menos, con su variante. */
  names: string[];
  /** Cuántos más hay además de los nombrados. */
  more: number;
}

const label = (item: LowStockItemDto): string => {
  const variant = Object.values(item.attributes ?? {}).filter(Boolean).join(' ');
  return variant ? `${item.product_name} (${variant})` : item.product_name;
};

/** Variantes con stock por debajo de cero: se vendió más de lo que había registrado. */
export function summarizeNegativeStock(
  items: LowStockItemDto[],
  max = 5,
): NegativeStockSummary | null {
  const negative = items.filter(item => item.stock < 0).sort((a, b) => a.stock - b.stock);
  if (negative.length === 0) return null;
  return {
    count: negative.length,
    names: negative.slice(0, max).map(item => `${label(item)}: ${item.stock}`),
    more: Math.max(0, negative.length - max),
  };
}
