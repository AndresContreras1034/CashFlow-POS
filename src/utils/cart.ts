import type { CreateSalePaymentDto } from '../types';
import { QTY_SCALE, lineAmount, lineAmountChecked, parseQty, type QtyErrorCode } from './quantity';

export interface CartLine {
  variant_id: number;
  product_name: string;
  attributes: Record<string, string>;
  unit_price: number;
  quantity: number;
  discount: number;
  stock: number;
  /**
   * Venta fraccionada (solo celular, variante «Caja» con la capacidad `fractionalSales`). SOLO existe en una línea
   * cuya cantidad NO es múltiplo de 1000; en una entera no aparece y la línea es idéntica a la de siempre.
   * `quantity` entonces es el techo (informativo).
   */
  qty_milli?: number;
  /** La variante admite fracciones (casilla «Caja» del inventario del PC). */
  fractional?: boolean;
  /** Stock exacto en milésimas; ausente = `stock × 1000`. */
  stock_milli?: number;
  /** Decimales de la moneda del PC con que se redondea una línea fraccionaria; ausente = 0 (COP). */
  decimals?: number;
}

export interface CheckoutInput {
  lines: CartLine[];
  payments: CreateSalePaymentDto[];
  isCourtesyFlag: boolean;
  cashReceived: number | null;
}

export interface CheckoutTotals {
  subtotal: number;
  courtesyMode: boolean;
  total: number;
  paymentsTotal: number;
  remaining: number;
  cashNet: number;
  cashShortage: boolean;
  cashChange: number | null;
  oversold: boolean;
  hasInvalidDiscount: boolean;
}

/** Cantidad de la línea en milésimas (1 unidad = 1000). */
export const lineMilli = (line: Pick<CartLine, 'quantity' | 'qty_milli'>): number => line.qty_milli ?? line.quantity * QTY_SCALE;

/** La línea lleva una cantidad no entera. */
export const isFractionalLine = (line: Pick<CartLine, 'qty_milli'>): boolean =>
  line.qty_milli !== undefined && line.qty_milli % QTY_SCALE !== 0;

/** Stock de la línea en milésimas. */
export const lineStockMilli = (line: Pick<CartLine, 'stock' | 'stock_milli'>): number => line.stock_milli ?? line.stock * QTY_SCALE;

/**
 * Pone la cantidad de la línea en milésimas, normalizada: un múltiplo de 1000 deja la línea ENTERA (sin `qty_milli`);
 * si no, `quantity` = techo y `qty_milli` = la cantidad exacta.
 */
export function withMilli<T extends CartLine>(line: T, milli: number): T {
  const { qty_milli: _drop, ...rest } = line;
  return milli % QTY_SCALE === 0
    ? { ...rest, quantity: milli / QTY_SCALE } as T
    : { ...rest, quantity: Math.ceil(milli / QTY_SCALE), qty_milli: milli } as T;
}

/**
 * Importe bruto de la línea (centésimas). Entera: `precio × cantidad` exacto, sin redondeo (igual que siempre).
 * Fraccionaria: `precio × milli / 1000` redondeado UNA vez, mitad hacia afuera de cero, al paso de la moneda.
 */
export function lineGross(line: CartLine): number {
  if (!isFractionalLine(line)) return line.unit_price * line.quantity;
  return lineAmount(line.unit_price, line.qty_milli!, line.decimals ?? 0) ?? 0;
}

/** Código si la línea fraccionaria no se puede cobrar (cuesta menos que la unidad mínima de la moneda); si no, null. */
export function lineAmountError(line: CartLine): QtyErrorCode | null {
  if (!isFractionalLine(line)) return null;
  const result = lineAmountChecked(line.unit_price, line.qty_milli!, line.decimals ?? 0);
  return 'error' in result ? result.error : null;
}

/** Primer error de importe del carrito (con su línea), o null. */
export function cartAmountError(lines: readonly CartLine[]): { line: CartLine; code: QtyErrorCode } | null {
  for (const line of lines) {
    const code = lineAmountError(line);
    if (code) return { line, code };
  }
  return null;
}

/**
 * Suma una cantidad (milésimas) a la línea de la variante, o crea la línea. SIEMPRE se fusiona por variante y se
 * suma en milésimas ANTES de calcular el importe: 0,5 + 0,5 de $3.333 vale $3.333, no $3.334.
 */
export function addMilliToCart(lines: readonly CartLine[], base: CartLine, milli: number): CartLine[] {
  const existing = lines.find(line => line.variant_id === base.variant_id);
  if (!existing) return [...lines, withMilli(base, milli)];
  return lines.map(line => (line === existing ? withMilli(line, lineMilli(line) + milli) : line));
}

/** Texto del vendedor → línea con esa cantidad, o el código del error (el campo decimal del carrito). */
export function setLineText(line: CartLine, text: string): { line: CartLine } | { error: QtyErrorCode } {
  const parsed = parseQty(text, line.fractional === true);
  if ('error' in parsed) return { error: parsed.error };
  return { line: withMilli(line, parsed.milli) };
}

export function lineNet(line: CartLine): number {
  return lineGross(line) - line.discount;
}

export function lineDiscountInvalid(line: CartLine): boolean {
  return line.discount < 0 || line.discount > lineGross(line);
}

export function cartSubtotal(lines: CartLine[]): number {
  return lines.reduce((sum, line) => sum + lineNet(line), 0);
}

export function cartHasInvalidDiscount(lines: CartLine[]): boolean {
  return lines.some(lineDiscountInvalid);
}

export function isCourtesyMode(
  lineCount: number,
  isCourtesyFlag: boolean,
  subtotal: number
): boolean {
  return lineCount > 0 && (isCourtesyFlag || subtotal === 0);
}

export function paymentsTotal(payments: CreateSalePaymentDto[]): number {
  return payments.reduce((sum, payment) => sum + (payment.amount || 0), 0);
}

export function cashNet(payments: CreateSalePaymentDto[]): number {
  return payments.reduce(
    (sum, payment) => sum + (payment.method === 'cash' ? payment.amount : 0),
    0
  );
}

export function computeCheckout(input: CheckoutInput): CheckoutTotals {
  const subtotal = cartSubtotal(input.lines);
  const courtesyMode = isCourtesyMode(input.lines.length, input.isCourtesyFlag, subtotal);
  const total = courtesyMode ? 0 : subtotal;
  const totalPayments = paymentsTotal(input.payments);
  const receivedCash = cashNet(input.payments);
  const cashShortage = input.cashReceived !== null && input.cashReceived < receivedCash;

  return {
    subtotal,
    courtesyMode,
    total,
    paymentsTotal: totalPayments,
    remaining: courtesyMode ? 0 : total - totalPayments,
    cashNet: receivedCash,
    cashShortage,
    cashChange:
      input.cashReceived !== null && !cashShortage
        ? input.cashReceived - receivedCash
        : null,
    oversold: input.lines.some((line) => lineMilli(line) > lineStockMilli(line)),
    hasInvalidDiscount: cartHasInvalidDiscount(input.lines),
  };
}

export function retryFingerprint(payload: unknown): string {
  return JSON.stringify(payload);
}

/** Cobro simplificado del celular: «Pagado» o «Fiado» (con «pagó ahora» = mixto). */
export type CollectMode = 'paid' | 'credit' | 'delivery';

export interface Collection {
  paymentMode: 'paid' | 'credit' | 'mixed';
  paidAmount: number;
  creditAmount: number;
  /** Mensaje si el cobro no se puede registrar; null si es válido. */
  error: string | null;
}

/**
 * Normaliza el cobro. «Fiado» con pago 0 es todo fiado; con pago = total se
 * convierte en «Pagado»; con pago mayor al total es un error (no se recorta).
 * `paidNow` null/NaN = valor no válido.
 */
export function computeCollection(
  total: number,
  mode: CollectMode,
  paidNow: number | null
): Collection {
  if (mode === 'paid' || total <= 0) {
    return { paymentMode: 'paid', paidAmount: Math.max(0, total), creditAmount: 0, error: null };
  }
  // «Al entregar»: queda todo por cobrar.
  if (mode === 'delivery') return { paymentMode: 'credit', paidAmount: 0, creditAmount: total, error: null };
  if (paidNow === null || !Number.isSafeInteger(paidNow) || paidNow < 0) {
    return { paymentMode: 'credit', paidAmount: 0, creditAmount: total, error: 'Escribe un valor válido en «¿Cuánto pagó ahora?»' };
  }
  if (paidNow > total) {
    return { paymentMode: 'mixed', paidAmount: paidNow, creditAmount: 0, error: 'Lo que pagó ahora no puede ser mayor que el total' };
  }
  if (paidNow === total) return { paymentMode: 'paid', paidAmount: total, creditAmount: 0, error: null };
  if (paidNow === 0) return { paymentMode: 'credit', paidAmount: 0, creditAmount: total, error: null };
  return { paymentMode: 'mixed', paidAmount: paidNow, creditAmount: total - paidNow, error: null };
}

/** Lo pagado se guarda como `cash` con `declared:false` (método no elegido). */
export function collectionPayments(collection: Collection): CreateSalePaymentDto[] {
  return collection.paidAmount > 0
    ? [{ method: 'cash', amount: collection.paidAmount, declared: false }]
    : [];
}
