import type { CreateSalePaymentDto } from '../types';

export interface CartLine {
  variant_id: number;
  product_name: string;
  attributes: Record<string, string>;
  unit_price: number;
  quantity: number;
  discount: number;
  stock: number;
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

export function lineGross(line: CartLine): number {
  return line.unit_price * line.quantity;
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
    oversold: input.lines.some((line) => line.quantity > line.stock),
    hasInvalidDiscount: cartHasInvalidDiscount(input.lines),
  };
}

export function retryFingerprint(payload: unknown): string {
  return JSON.stringify(payload);
}

/** Cobro simplificado del celular: «Pagado» o «Fiado» (con «pagó ahora» = mixto). */
export type CollectMode = 'paid' | 'credit';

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
