/** Cómo se muestra el cobro de una venta en el historial (cobro simplificado Pagado / Fiado). */
import type { SaleDetail } from '../types';

const METHOD_LABEL: Record<string, string> = { cash: 'Efectivo', card: 'Tarjeta', transfer: 'Transferencia' };

/** «Pagado» / «Fiado» / «Pagado + Fiado» para ventas nuevas; null para ventas anteriores con método elegido. */
export function collectionLabel(sale: Pick<SaleDetail, 'payment_mode' | 'credit' | 'payments' | 'paid_amount'>): string | null {
  const credit = sale.credit?.amount ?? 0;
  const noMethod = sale.payments.length > 0 && sale.payments.every(payment => payment.declared === false);
  if (sale.credit?.on_delivery && sale.payments.length === 0) return 'Cobrar al entregar';
  if (sale.payment_mode === 'credit' || (credit > 0 && sale.payments.length === 0)) return 'Fiado';
  if (sale.payment_mode === 'mixed' || (credit > 0 && sale.payments.length > 0)) return 'Pagado + Fiado';
  if (sale.payment_mode === 'paid' || noMethod) return 'Pagado';
  return null;
}

export interface PaymentLine { key: string; label: string; amount: number }

/** Renglones de la sección «Pagos»: un pago sin método dice «Pagado», no «Efectivo»; el fiado va aparte. */
export function paymentLines(
  sale: Pick<SaleDetail, 'payments' | 'credit'>,
): PaymentLine[] {
  const lines: PaymentLine[] = sale.payments.map(payment => ({
    key: `p${payment.id}`,
    label: payment.declared === false ? 'Pagado' : METHOD_LABEL[payment.method] ?? payment.method,
    amount: payment.amount,
  }));
  const credit = sale.credit?.amount ?? 0;
  if (credit > 0) lines.push({ key: 'credit', label: 'Fiado', amount: credit });
  return lines;
}
