/** Líneas del carrito que piden más de lo que dice el sistema, sumando las repetidas. */
export function oversellQuestion(
  lines: { variant_id: number; product_name: string; quantity: number; stock: number }[],
): string | null {
  const totals = new Map<number, { name: string; quantity: number; stock: number }>();
  for (const line of lines) {
    const total = totals.get(line.variant_id);
    if (total) total.quantity += line.quantity;
    else totals.set(line.variant_id, { name: line.product_name, quantity: line.quantity, stock: line.stock });
  }
  const over = [...totals.values()].filter(total => total.quantity > total.stock);
  if (over.length === 0) return null;
  return over
    .map(total => `${total.name}: el sistema dice ${total.stock}, ¿vender ${total.quantity}?`)
    .join('\n');
}
