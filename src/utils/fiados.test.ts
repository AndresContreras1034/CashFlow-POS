import { describe, expect, it } from 'vitest';
import type { FiadoRow } from '../types/fiados';
import { agingBucket, fiadosToCsv, groupByDebtor, summarize } from './fiados';

const row = (patch: Partial<FiadoRow>): FiadoRow => ({
  id: 1,
  origin: 'pc',
  customer_id: 1,
  customer_name: 'Tienda Sol',
  customer_address: 'Calle 1, Soacha',
  store_name: 'Tienda Sol',
  worker_id: 'w1',
  worker_name: 'Ana',
  credit_date: '2026-12-01',
  due_date: null,
  total: 100_000,
  paid: 0,
  balance: 100_000,
  last_payment_at: null,
  payments_count: 0,
  status: 'open',
  days_old: 3,
  days_overdue: 0,
  note: null,
  ...patch,
});

describe('fiados', () => {
  it('clasifica la antigüedad en los límites', () => {
    expect(agingBucket(0)).toBe('0-7');
    expect(agingBucket(7)).toBe('0-7');
    expect(agingBucket(8)).toBe('8-15');
    expect(agingBucket(30)).toBe('16-30');
    expect(agingBucket(31)).toBe('31-60');
    expect(agingBucket(61)).toBe('60+');
  });

  it('suma solo lo que tiene saldo y separa lo vencido', () => {
    const totals = summarize([
      row({ id: 1 }),
      row({ id: 2, status: 'overdue', days_old: 40, balance: 50_000, paid: 10_000, customer_id: 2, customer_name: 'Luna' }),
      row({ id: 3, status: 'paid', balance: 0, paid: 100_000 }),
      row({ id: 4, status: 'voided', balance: 100_000 }),
    ]);
    expect(totals.balance).toBe(150_000);
    expect(totals.overdueBalance).toBe(50_000);
    expect(totals.debtors).toBe(2);
    expect(totals.collected).toBe(110_000);
    expect(totals.byAge['31-60']).toBe(50_000);
  });

  it('agrupa por cliente y por tienda sin vincular', () => {
    const groups = groupByDebtor([
      row({ id: 1, balance: 10 }),
      row({ id: 2, balance: 30, days_old: 20 }),
      row({ id: 3, customer_id: null, customer_name: null, store_name: 'La Esquina', customer_address: null, balance: 25 }),
    ]);
    expect(groups.map(g => [g.name, g.balance, g.count])).toEqual([
      ['Tienda Sol', 40, 2],
      ['La Esquina', 25, 1],
    ]);
    expect(groups[0].oldestDays).toBe(20);
    expect(groups[1].municipality).toBe('Sin municipio');
  });

  it('el CSV neutraliza fórmulas y escapa comas', () => {
    const csv = fiadosToCsv([row({ customer_name: '=SUMA(A1)', store_name: 'x, y' })]);
    expect(csv.split('\n')[1].startsWith("'=SUMA(A1)")).toBe(true);
    expect(csv.split('\n')[0]).toContain('Saldo');
  });
});
