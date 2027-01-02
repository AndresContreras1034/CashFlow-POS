import { getSaleReturn, listSaleReturns } from '../services/returns.service';
import type { ReturnDetail } from '../types/returns';

export interface SaleReturned {
  /** Unidades devueltas por línea de la venta. */
  byItem: Record<number, number>;
  lines: { name: string; quantity: number; value: number }[];
  /** Centésimas. */
  value: number;
}

/** Suma las devoluciones vigentes (no anuladas) de una venta; `null` si no tiene. */
export function summarizeReturns(returns: ReturnDetail[]): SaleReturned | null {
  const active = returns.filter(item => item.status === 'confirmed');
  if (active.length === 0) return null;
  const byItem: Record<number, number> = {};
  const lines: SaleReturned['lines'] = [];
  for (const line of active.flatMap(item => item.items)) {
    byItem[line.sale_item_id] = (byItem[line.sale_item_id] ?? 0) + line.quantity;
    lines.push({ name: line.product_name, quantity: line.quantity, value: line.value });
  }
  return { byItem, lines, value: active.reduce((sum, item) => sum + item.total_value, 0) };
}

export async function loadSaleReturned(saleId: number): Promise<SaleReturned | null> {
  const list = await listSaleReturns({ sale_id: saleId, page_size: 50 });
  return summarizeReturns(await Promise.all((list?.data ?? []).map(row => getSaleReturn(row.id))));
}
