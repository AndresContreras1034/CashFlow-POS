// Lógica pura del campo de cantidad decimal del carrito (celular, variantes «Caja» con `fractionalSales`).
// Sin React: se prueba sola. El texto del vendedor se parsea con `parseQty` (coma o punto, hasta 3 decimales); lo que no es
// válido NO cambia la línea (se conserva la cantidad previa) y devuelve un mensaje en español.
import { formatMoney } from './format';
import { lineAmountError, lineGross, lineMilli, setLineText, withMilli, type CartLine } from './cart';
import { QTY_SCALE, formatQty } from './quantity';
import { qtyErrorMessage } from './qtyMessages';

/** Atajos: PONEN la cantidad (no suman). El texto del botón es solo pantalla; el `aria-label` lleva el decimal. */
export const QTY_CHIPS: readonly { glyph: string; milli: number; aria: string }[] = [
  { glyph: '½', milli: 500, aria: 'Poner 0,5' },
  { glyph: '¼', milli: 250, aria: 'Poner 0,25' },
  { glyph: '⅛', milli: 125, aria: 'Poner 0,125' },
  { glyph: '1', milli: 1000, aria: 'Poner 1' },
];

export type FieldResult = { line: CartLine; error?: undefined } | { line: CartLine; error: string };

/** ¿Este campo es el decimal? Solo con la capacidad del PC y una variante «Caja»; si no, todo como hoy. */
export const usesDecimalField = (line: Pick<CartLine, 'fractional'>, fractionalSales: boolean): boolean =>
  fractionalSales && line.fractional === true;

/** Valida el importe de la línea ya cambiada (cuesta menos de la unidad mínima de la moneda…). */
function checkAmount(next: CartLine): FieldResult {
  const code = lineAmountError(next);
  return code ? { line: next, error: qtyErrorMessage(code) } : { line: next };
}

/** El vendedor terminó de escribir (al salir del campo o Enter). */
export function commitText(line: CartLine, text: string): FieldResult & { text: string } {
  const parsed = setLineText(line, text);
  if ('error' in parsed) return { line, error: qtyErrorMessage(parsed.error), text };
  const checked = checkAmount(parsed.line);
  // Texto normalizado («0.125» → «0,125»); si el importe no sirve, la línea anterior se conserva.
  return checked.error ? { line, error: checked.error, text } : { ...checked, text: formatQty(lineMilli(parsed.line)) };
}

/** Un atajo (½ ¼ ⅛ 1) pone la cantidad. */
export function applyChip(line: CartLine, milli: number): FieldResult & { text: string } {
  const next = withMilli(line, milli);
  const checked = checkAmount(next);
  return checked.error ? { line, error: checked.error, text: formatQty(lineMilli(line)) } : { ...checked, text: formatQty(milli) };
}

/** «−» / «+»: una unidad entera (delta = ±1). «−» no baja de cero: para quitar se usa ✕. */
export function stepLine(line: CartLine, deltaUnits: 1 | -1): FieldResult & { text: string } {
  const milli = lineMilli(line) + deltaUnits * QTY_SCALE;
  if (milli <= 0) {
    return { line, error: 'La cantidad no puede bajar de cero: para quitar el producto usa ✕.', text: formatQty(lineMilli(line)) };
  }
  const next = withMilli(line, milli);
  if (milli > 100_000_000) return { line, error: qtyErrorMessage('fuera_de_rango'), text: formatQty(lineMilli(line)) };
  return { ...checkAmount(next), text: formatQty(milli) };
}

/** «0,5 × $3.333 = $1.667»: siempre se ve el importe que se cobra por la línea. */
export const amountText = (line: CartLine): string =>
  `${formatQty(lineMilli(line))} × ${formatMoney(line.unit_price)} = ${formatMoney(lineGross(line))}`;

/** Stock para mostrar: «2,5» en una «Caja»; el entero de siempre en lo demás. */
export const stockText = (line: Pick<CartLine, 'stock' | 'stock_milli' | 'fractional'>, fractionalSales: boolean): string =>
  fractionalSales && line.fractional && line.stock_milli !== undefined ? formatQty(line.stock_milli) : String(line.stock);
