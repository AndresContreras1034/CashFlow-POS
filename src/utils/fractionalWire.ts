// Cómo viaja una línea de venta con cantidad fraccionaria (jornada y ediciones). Puro y sin dependencias de pantalla.
//
// - Línea ENTERA: sale EXACTAMENTE como siempre (`quantity: 3`, sin campo nuevo).
// - Línea FRACCIONARIA: `quantity: 0` (centinela: un PC viejo rechaza solo esa venta con «cantidad positiva») y
//   `quantity_milli` (entero 1..100 000 000, no múltiplo de 1000).
// - El importe bruto de una línea fraccionaria NO se recalcula al exportar: es `subtotal + discount` guardado al
//   venderla (el redondeo se hizo una sola vez, con los decimales de la moneda de ese momento).
import { QTY_SCALE } from './quantity';

type Qty = { quantity: number; qty_milli?: number };

export const isFractionalItem = (item: Pick<Qty, 'qty_milli'>): boolean =>
  item.qty_milli !== undefined && item.qty_milli % QTY_SCALE !== 0;

/** Los campos de cantidad de la línea tal como viajan. */
export function wireQuantity(item: Qty): { quantity: number; quantity_milli?: number } {
  return isFractionalItem(item) ? { quantity: 0, quantity_milli: item.qty_milli } : { quantity: item.quantity };
}

/** Importe bruto de la línea (antes de su descuento), como lo calculó el celular al venderla. */
export function grossOfItem(item: Qty & { unit_price: number; subtotal: number; discount: number }): number {
  return isFractionalItem(item) ? item.subtotal + item.discount : item.quantity * item.unit_price;
}

/** Subtotal de la línea tal como viaja: bruto − descuento. */
export const netOfItem = (item: Qty & { unit_price: number; subtotal: number; discount: number }): number =>
  grossOfItem(item) - item.discount;

/** ¿Alguna línea de la venta es fraccionaria? */
export const hasFractionalItems = (items: readonly Pick<Qty, 'qty_milli'>[]): boolean => items.some(isFractionalItem);

/** Δ de milésimas → unidades enteras para lectores viejos: redondeo hacia afuera de cero (conservador). */
export const milliToUnitsAway = (milli: number): number => (milli < 0 ? -Math.ceil(-milli / QTY_SCALE) : Math.ceil(milli / QTY_SCALE));

/** ¿Alguna línea ya en forma de viaje (`quantity_milli`) es fraccionaria? */
export const hasFractionalWire = (items: readonly { quantity_milli?: number }[] | undefined): boolean =>
  items?.some(item => item.quantity_milli !== undefined) ?? false;
