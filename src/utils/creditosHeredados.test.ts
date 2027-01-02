import { describe, expect, it } from 'vitest';
import { carriedRows, type CreditPaymentRecord } from './credits';

const carried = [{
  credit_id: 'cr-1', worker_id: 'w2', customer_id: 7, date: '2026-12-01', due_date: '2026-12-31',
  amount: 10_000, payment_ids: ['ya'],
}];
const payment = (id: string, amount: number): CreditPaymentRecord => ({
  id, creditId: 'cr-1', saleId: 0, workerId: 'w2', amount, method: 'cash',
  paidAt: '2027-01-02T10:00:00-05:00', createdAt: '2027-01-02T10:00:00-05:00', sentExportId: null,
});

describe('fiados heredados de otro celular', () => {
  it('no vuelve a restar lo que el PC ya descontó', () => {
    const [row] = carriedRows(carried, [payment('ya', 2_000), payment('nuevo', 3_000)], '2027-01-05', new Set());
    expect(row).toMatchObject({ balance: 7_000, storeId: '7', saleId: 0, status: 'vencido', daysOverdue: 5 });
  });

  it('no duplica los que vendió este celular', () => {
    expect(carriedRows(carried, [], '2027-01-05', new Set(['cr-1']))).toEqual([]);
  });
});
