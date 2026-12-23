import { describe, expect, it } from 'vitest';
import { buildMyDay, pendingText } from './myDay';
import type { SaleDetail } from '../types';
import type { CreditPaymentRecord } from './credits';

const sale = (id: number, total: number, credit: number, status = 'completed'): SaleDetail => ({
  id, store_id: 'T1', status, total, created_at: '2026-12-23T15:00:00.000Z', items: [], item_names: [],
  payments: [{ id: 1, sale_id: id, method: 'cash', amount: total - credit, declared: false }],
  ...(credit > 0 ? { credit: { id: `c${id}`, amount: credit }, paid_amount: total - credit } : {}),
} as unknown as SaleDetail);
const pay = (id: string, amount: number, paidAt: string, sent: string | null = null): CreditPaymentRecord => ({
  id, creditId: 'x', saleId: 1, workerId: 'w', amount, method: 'cash', paidAt, createdAt: paidAt, sentExportId: sent,
});
const none = { sales: 0, reports: 0, returnReports: 0, deliveryResults: 0, unconfirmedWorkdays: 0 };

describe('Mi día', () => {
  it('suma ventas, fiado, abonos de hoy y efectivo esperado (enteros exactos)', () => {
    const day = buildMyDay(
      [sale(1, 96_500, 0), sale(2, 200_001, 50_001), sale(3, 999, 0, 'cancelled')],
      [pay('a', 30_000, '2026-12-23T16:00:00.000Z'), pay('b', 7_777, '2026-12-22T16:00:00.000Z', 'exp-1')],
      '2026-12-23', none,
    );
    expect(day).toMatchObject({ sales: 2, total: 296_501, credit: 50_001, collected: 246_500, abonosCount: 1, abonosTotal: 30_000, expectedCash: 276_500 });
    expect(day.collected + day.credit).toBe(day.total);
  });
  it('cuenta abonos sin enviar de cualquier día y copia los pendientes', () => {
    const day = buildMyDay([], [pay('a', 1, '2026-12-20T16:00:00.000Z'), pay('b', 1, '2026-12-23T16:00:00.000Z', 'exp-1')], '2026-12-23', { ...none, sales: 3, unconfirmedWorkdays: 2 });
    expect(day.pending).toMatchObject({ abonos: 1, sales: 3, unconfirmedWorkdays: 2 });
    expect(day.expectedCash).toBe(1 * 0 + 1);
  });
  it('día vacío', () => {
    const day = buildMyDay([], [], '2026-12-23', none);
    expect(day).toMatchObject({ sales: 0, total: 0, expectedCash: 0, abonosCount: 0 });
    expect(pendingText(day.pending)).toBe('Todo lo de hoy ya salió del celular');
  });
  it('texto de pendientes con singular y plural', () => {
    expect(pendingText({ sales: 1, abonos: 2, reports: 0, returnReports: 1, deliveryResults: 0, unconfirmedWorkdays: 0 }))
      .toBe('Por enviar: 1 venta, 2 abonos, 1 devolución');
  });
});
