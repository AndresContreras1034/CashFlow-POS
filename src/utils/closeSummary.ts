/**
 * Resumen de cierre del día del entregador (QOE-10, D8): se calcula en el celular con la agenda y los resultados locales;
 * funciona con cualquier PC (no necesita capacidades). Dinero en centavos enteros, sin redondeos.
 */
import type { AgendaItem } from './agenda';
import { resultForEntry, type DeliveryReason, type DeliveryResultRecord } from './deliveryResults';

export interface CloseSummary {
  total: number;
  delivered: number;
  /** Entregadas con faltantes (cuentan también en `delivered`). */
  partial: number;
  notDelivered: number;
  pending: number;
  /** No entregadas por motivo (solo los que aparecen). */
  byReason: Partial<Record<DeliveryReason, number>>;
  /** Centavos que el pedido decía cobrar en lo entregado, y lo que se anotó como cobrado. */
  dueDelivered: number;
  collected: number;
  /** Lo que falta por cobrar de lo entregado (nunca negativo) y lo que se cobró de más. */
  toCollect: number;
  overCollected: number;
  /** Entregas pendientes y no entregadas: lo que quedó por cobrar de ellas si se hubieran entregado. */
  dueNotDelivered: number;
}

export function computeCloseSummary(items: readonly AgendaItem[], results: readonly DeliveryResultRecord[]): CloseSummary {
  const summary: CloseSummary = {
    total: 0, delivered: 0, partial: 0, notDelivered: 0, pending: 0, byReason: {},
    dueDelivered: 0, collected: 0, toCollect: 0, overCollected: 0, dueNotDelivered: 0,
  };
  for (const { entry, day } of items) {
    if (entry.kind !== 'delivery') continue;
    summary.total += 1;
    const due = entry.amountDue ?? 0;
    const result = resultForEntry(entry.saleId, day, results);
    if (!result) { summary.pending += 1; summary.dueNotDelivered += due; continue; }
    if (result.status === 'delivered') {
      summary.delivered += 1;
      if (result.partial) summary.partial += 1;
      summary.dueDelivered += due;
      summary.collected += result.collected ?? 0;
    } else {
      summary.notDelivered += 1;
      summary.dueNotDelivered += due;
      const reason = result.reason ?? 'other';
      summary.byReason[reason] = (summary.byReason[reason] ?? 0) + 1;
    }
  }
  summary.toCollect = Math.max(0, summary.dueDelivered - summary.collected);
  summary.overCollected = Math.max(0, summary.collected - summary.dueDelivered);
  return summary;
}
