// Cantidad a devolver en fracciones (celular, informes de devolución). Pura y sin React: se prueba sola.
// REUTILIZA el campo decimal del carrito (`quantityField.ts`: parseQty, atajos ½ ¼ ⅛, importe con `lineAmount`) y le pone encima
// el tope en milésimas (vendido − ya devuelto). Solo se usa con la capacidad `fractionalSales` y una línea fraccionaria
// o variante «Caja»; en lo demás la pantalla sigue con los enteros de siempre.
import { lineMilli, type CartLine } from './cart';
import { applyChip, commitText, stepLine, type FieldResult } from './quantityField';
import { QTY_SCALE, formatQty } from './quantity';
import { overReturnMessage, type ReturnDraft, type ReturnLimit } from './returnReports';

export type ReturnItem = ReturnDraft['items'][number];

/** ¿Este renglón usa el campo decimal? Dos candados: capacidad del PC y línea/variante fraccionaria de la venta. */
export const isDecimalReturn = (limit: ReturnLimit | undefined, fractionalSales: boolean): boolean =>
  fractionalSales && limit?.fractional === true;

export const itemMilli = (item: ReturnItem): number => item.quantity_milli ?? item.quantity * QTY_SCALE;

/** Tope del renglón en milésimas (lo vendido menos lo ya declarado). */
export const limitMilli = (limit: ReturnLimit | undefined, fallbackMax: number): number =>
  limit?.maxMilli ?? (limit?.max ?? fallbackMax) * QTY_SCALE;

/** Pone la cantidad normalizada: múltiplo de 1000 = entero (sin `quantity_milli`); si no, `quantity` = techo + `quantity_milli`. */
export function setItemMilli(item: ReturnItem, milli: number): ReturnItem {
  const { quantity_milli: _drop, ...rest } = item;
  return milli % QTY_SCALE === 0
    ? { ...rest, quantity: milli / QTY_SCALE }
    : { ...rest, quantity: Math.ceil(milli / QTY_SCALE), quantity_milli: milli };
}

/** El renglón como línea del carrito, para reutilizar el campo decimal (misma `lineAmount`, mismo redondeo). */
export function toReturnLine(item: ReturnItem, limit: ReturnLimit | undefined, decimals: number, index: number): CartLine {
  return {
    variant_id: index, product_name: item.name, attributes: {}, unit_price: limit?.unitPrice ?? 0, quantity: item.quantity,
    ...(item.quantity_milli !== undefined ? { qty_milli: item.quantity_milli } : {}),
    discount: 0, stock: 0, fractional: true, decimals,
  };
}

export interface ReturnFieldResult { item: ReturnItem; text: string; error?: string }

/** Aplica el tope en milésimas al resultado del campo del carrito. Un valor inválido o que pasa el tope NO cambia el renglón. */
function capped(item: ReturnItem, limit: ReturnLimit | undefined, result: FieldResult & { text: string }): ReturnFieldResult {
  if (result.error) return { item, text: result.text, error: result.error };
  const milli = lineMilli(result.line);
  const max = limitMilli(limit, Number.POSITIVE_INFINITY);
  if (milli > max) return { item, text: formatQty(itemMilli(item)), error: overReturnMessage(item.name, max) };
  return { item: setItemMilli(item, milli), text: result.text };
}

export const commitReturnText = (item: ReturnItem, limit: ReturnLimit | undefined, decimals: number, index: number, text: string): ReturnFieldResult =>
  capped(item, limit, commitText(toReturnLine(item, limit, decimals, index), text));

export const chipReturn = (item: ReturnItem, limit: ReturnLimit | undefined, decimals: number, index: number, milli: number): ReturnFieldResult =>
  capped(item, limit, applyChip(toReturnLine(item, limit, decimals, index), milli));

export const stepReturn = (item: ReturnItem, limit: ReturnLimit | undefined, decimals: number, index: number, delta: 1 | -1): ReturnFieldResult =>
  capped(item, limit, stepLine(toReturnLine(item, limit, decimals, index), delta));

/** Primera cantidad al agregar un renglón decimal: una unidad, o lo que quede si es menos (0,75). */
export const firstReturnMilli = (limit: ReturnLimit | undefined): number => Math.min(QTY_SCALE, limitMilli(limit, 1));

/** Volver a tocar el mismo producto suma una unidad sin pasar del tope. */
export const addReturnMilli = (item: ReturnItem, limit: ReturnLimit | undefined): ReturnItem =>
  setItemMilli(item, Math.min(limitMilli(limit, Number.POSITIVE_INFINITY), itemMilli(item) + QTY_SCALE));
