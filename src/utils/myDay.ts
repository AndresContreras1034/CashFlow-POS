/**
 * QOE-04 «Mi día»: lo que el vendedor debe tener en la mano y lo que falta por enviar.
 * Solo SUMA lo que ya está guardado (no recalcula importes de venta): reutiliza `summarizePeriod`
 * para ventas / fiado / cobrado y suma los abonos del día.
 */
import type { SaleDetail } from '../types';
import type { CreditPaymentRecord } from './credits';
import { bogotaDate } from './mobileWorkday';
import { summarizePeriod } from './periodReport';

export interface PendingCounts {
  /** Ventas que aún no salieron en una jornada. */
  sales: number;
  /** Abonos sin enviar (de cualquier día). */
  abonos: number;
  /** Informes de visita, devoluciones y entregas sin enviar. */
  reports: number;
  returnReports: number;
  deliveryResults: number;
  /** Jornadas enviadas que el PC todavía no confirma. */
  unconfirmedWorkdays: number;
}

export interface MyDay {
  sales: number;
  /** Total de ventas completadas hoy. */
  total: number;
  /** Cobrado en las ventas de hoy (total − fiado). */
  collected: number;
  /** Parte fiada hoy. */
  credit: number;
  abonosCount: number;
  abonosTotal: number;
  /** Cobrado hoy al entregar pedidos. */
  deliveryCollected: number;
  /** Cobrado en ventas + abonos de hoy. El celular no distingue efectivo de transferencia («Pagado» no pide método). */
  expectedCash: number;
  pending: PendingCounts;
}

export function buildMyDay(
  sales: readonly SaleDetail[],
  payments: readonly CreditPaymentRecord[],
  today: string,
  pending: Omit<PendingCounts, 'abonos'>,
  deliveryCollected = 0,
): MyDay {
  const summary = summarizePeriod([...sales], [], () => undefined, { from: today, to: today });
  const todays = payments.filter(payment => bogotaDate(payment.paidAt) === today);
  const abonosTotal = todays.reduce((sum, payment) => sum + payment.amount, 0);
  return {
    sales: summary.sales,
    total: summary.total,
    collected: summary.collected,
    credit: summary.credit,
    abonosCount: todays.length,
    abonosTotal,
    deliveryCollected,
    expectedCash: deliveryCollected + summary.collected + todays.filter(payment => payment.method !== 'transfer').reduce((sum, payment) => sum + payment.amount, 0),
    pending: { ...pending, abonos: payments.filter(payment => payment.sentExportId === null).length },
  };
}

/** «Todo enviado» o «3 ventas, 1 abono…» por enviar. */
export function pendingText(pending: PendingCounts): string {
  const part = (count: number, one: string, many: string) => (count > 0 ? [`${count} ${count === 1 ? one : many}`] : []);
  const items = [
    ...part(pending.sales, 'venta', 'ventas'),
    ...part(pending.abonos, 'abono', 'abonos'),
    ...part(pending.reports, 'informe de visita', 'informes de visita'),
    ...part(pending.returnReports, 'devolución', 'devoluciones'),
    ...part(pending.deliveryResults, 'entrega', 'entregas'),
  ];
  return items.length === 0 ? 'Todo lo de hoy ya salió del celular' : `Por enviar: ${items.join(', ')}`;
}
