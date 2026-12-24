// Valor neto cobrado por línea de una venta, para ESTIMAR lo que valdrá una devolución. Es un espejo EXACTO de la
// fuente de verdad en el PC (`returns/calc.rs::net_per_line` + `sales/repository.rs::allocate_proportionally`):
// el descuento global (descuento de la venta menos los descuentos de línea) se reparte entre las líneas en proporción
// a su subtotal, con el resto hacia los mayores residuos (desempate: la primera línea). Aritmética entera con BigInt.

/** Reparte `amount` entre `weights` en proporción; la suma de las partes es exactamente `amount`. */
export function allocateProportionally(amount: number, weights: readonly number[]): number[] {
  const w = weights.map(weight => BigInt(Math.max(0, weight)));
  const total = w.reduce((sum, weight) => sum + weight, 0n);
  if (amount <= 0 || total === 0n) return weights.map(() => 0);
  const big = BigInt(amount);
  const shares = w.map(weight => (big * weight) / total);
  const remainders = w.map((weight, index) => ({ index, rest: (big * weight) % total }));
  let missing = Number(big - shares.reduce((sum, share) => sum + share, 0n));
  remainders.sort((a, b) => (a.rest === b.rest ? a.index - b.index : a.rest > b.rest ? -1 : 1));
  for (const { index } of remainders) {
    if (missing <= 0) break;
    shares[index] += 1n;
    missing -= 1;
  }
  return shares.map(Number);
}

/**
 * Neto cobrado por línea (después del descuento global, IVA incluido). `null` si los datos son incoherentes
 * (el descuento total no cubre los de línea) o si la suma no da el total de la venta: ahí no se estima nada.
 */
export function netPerLine(
  sale: { discount: number; total: number },
  lines: readonly { discount: number; subtotal: number }[],
): number[] | null {
  const lineDiscounts = lines.reduce((sum, line) => sum + line.discount, 0);
  const global = sale.discount - lineDiscounts;
  if (global < 0) return null;
  const shares = allocateProportionally(global, lines.map(line => line.subtotal));
  const nets = lines.map((line, index) => line.subtotal - shares[index]);
  return nets.reduce((sum, net) => sum + net, 0) === sale.total ? nets : null;
}
