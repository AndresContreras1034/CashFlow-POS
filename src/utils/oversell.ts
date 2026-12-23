import { QTY_SCALE, formatQty } from './quantity';

/**
 * Líneas del carrito que piden más de lo que dice el sistema, sumando las repetidas.
 * Se compara en milésimas (`qty_milli` / `stock_milli`; ausentes = `× 1000`): con enteros el texto es el de siempre.
 */
export function oversellQuestion(
  lines: { variant_id: number; product_name: string; quantity: number; stock: number; qty_milli?: number; stock_milli?: number }[],
): string | null {
  const totals = new Map<number, { name: string; quantity: number; stock: number }>();
  for (const line of lines) {
    const milli = line.qty_milli ?? line.quantity * QTY_SCALE;
    const total = totals.get(line.variant_id);
    if (total) total.quantity += milli;
    else totals.set(line.variant_id, { name: line.product_name, quantity: milli, stock: line.stock_milli ?? line.stock * QTY_SCALE });
  }
  const over = [...totals.values()].filter(total => total.quantity > total.stock);
  if (over.length === 0) return null;
  return over
    .map(total => `${total.name}: el sistema dice ${formatQty(total.stock)}, ¿vender ${formatQty(total.quantity)}?`)
    .join('\n');
}
