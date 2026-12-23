import type { PaymentMethod } from '../types';

/** Rótulo del cobro que el celular guarda sin método declarado («Pagado» simple). */
export const UNSPECIFIED_PAYMENT_LABEL = 'Pagado (sin método)';

const METHOD_LABELS: Record<PaymentMethod, string> = {
  cash: 'Efectivo',
  card: 'Tarjeta',
  transfer: 'Transferencia',
};

/**
 * Rótulo de una fila del informe por método: lo «sin método» (`unspecified`) se muestra aparte
 * y NO se mezcla con el efectivo que el vendedor eligió.
 */
export function paymentMethodLabel(method: PaymentMethod, unspecified = false): string {
  return unspecified ? UNSPECIFIED_PAYMENT_LABEL : METHOD_LABELS[method] ?? method;
}

/** Clave estable de una fila del informe por método (método + origen). */
export function paymentMethodKey(method: PaymentMethod, unspecified = false): string {
  return unspecified ? `${method}:default` : method;
}

interface PaymentSummaryInput {
  payments: { amount: number }[];
  credit_total?: number;
}

/**
 * Línea «Pagado $X · Fiado $Y» del detalle de una venta. Devuelve `null` si no hubo fiado
 * (las ventas de siempre no cambian).
 */
export function paidAndCreditSummary(
  sale: PaymentSummaryInput,
  formatMoney: (minor: number) => string,
): string | null {
  const credit = sale.credit_total ?? 0;
  if (credit <= 0) return null;
  const paid = sale.payments.reduce((sum, payment) => sum + payment.amount, 0);
  return `Pagado ${formatMoney(paid)} · Fiado ${formatMoney(credit)}`;
}
