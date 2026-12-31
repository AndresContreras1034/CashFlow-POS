import { describe, expect, it } from 'vitest';
import type { SaleDetail } from '../types';
import { MOCK_STORES } from '../test/fixtures';
import {
  buildCreditRows, creditBalance, creditPaymentError, creditStatus, groupCreditsByStore, paidAtFor, toExportCreditPayment,
  type CreditPaymentRecord,
} from './credits';
import { buildMobileWorkdays } from './mobileWorkday';
import { ALL_CAPABILITIES, NO_CAPABILITIES } from './pcCapabilities';
import { validateWorkday } from './workday';

const TODAY = '2026-12-22';
const sale = (id: number, creditId: string, amount: number, extra: Partial<SaleDetail> = {}, due: string | null = '2026-12-30'): SaleDetail => ({
  id, store_id: MOCK_STORES[0].id, customer_id: null, subtotal: 15_000_000, tax: 0, discount: 0, total: 15_000_000,
  status: 'completed', notes: null, courtesy_reason: null, cash_received: null, change_given: null, created_by: 'x',
  created_at: '2026-12-20T15:00:00.000Z', voided_at: null, void_reason: null, voided_by: null,
  items: [{ id: 1, sale_id: id, variant_id: 1, quantity: 50, unit_price: 300_000, unit_cost: null, discount: 0, tax: 0, subtotal: 15_000_000 }],
  payments: [], item_names: [{ item_id: 1, product_name: 'Gomitas', sku: null, attributes: {} }],
  credit: { id: creditId, amount, due_date: due, note: null }, payment_mode: 'credit', paid_amount: 0,
  ...extra,
} as SaleDetail);
const pay = (id: string, creditId: string, amount: number, extra: Partial<CreditPaymentRecord> = {}): CreditPaymentRecord => ({
  id, creditId, saleId: 1, workerId: 'w1', amount, method: 'cash', paidAt: '2026-12-21T15:00:00.000Z',
  createdAt: '2026-12-21T15:00:00.000Z', sentExportId: null, ...extra,
});

describe('saldo del fiado', () => {
  it('sin abonos: el saldo es el monto', () => {
    const [row] = buildCreditRows([sale(1, 'c1', 5_000_000)], [], TODAY);
    expect(row).toMatchObject({ amount: 5_000_000, paid: 0, balance: 5_000_000, status: 'al_dia', payments: [] });
  });
  it('un abono resta', () => {
    const [row] = buildCreditRows([sale(1, 'c1', 5_000_000)], [pay('p1', 'c1', 1_000_000)], TODAY);
    expect(row).toMatchObject({ paid: 1_000_000, balance: 4_000_000, status: 'al_dia' });
  });
  it('varios abonos suman, solo los de ese fiado; pagado al llegar a 0', () => {
    const payments = [pay('p1', 'c1', 1_000_000), pay('p2', 'c1', 2_000_000), pay('p3', 'otro', 9_000_000), pay('p4', 'c1', 2_000_000)];
    const [row] = buildCreditRows([sale(1, 'c1', 5_000_000)], payments, TODAY);
    expect(row.payments.map(p => p.id)).toEqual(['p1', 'p2', 'p4']);
    expect(row).toMatchObject({ paid: 5_000_000, balance: 0, status: 'pagado' });
  });
  it('resta lo que el PC descontó por fuera del celular, sin pasarse de los límites', () => {
    const balance = (adjusted: number, payments: CreditPaymentRecord[] = []) =>
      buildCreditRows([sale(1, 'c1', 1_000)], payments, TODAY, new Set(), new Map([['c1', adjusted]]))[0];
    expect(balance(300, [pay('p', 'c1', 200)])).toMatchObject({ paid: 200, adjusted: 300, balance: 500 });
    expect(balance(5_000)).toMatchObject({ balance: 0, status: 'pagado' });
    expect(balance(-200, [pay('p', 'c1', 200)])).toMatchObject({ balance: 1_000 });
  });
  it('si un fiado se editó por debajo de lo abonado, el saldo no es negativo', () => {
    expect(creditBalance(1_000_000, [{ amount: 1_500_000 }])).toBe(0);
  });
  it('estado: vencido solo con saldo y fecha pasada', () => {
    expect(creditStatus(10, '2026-12-21', TODAY)).toBe('vencido');
    expect(creditStatus(10, '2026-12-22', TODAY)).toBe('al_dia');
    expect(creditStatus(10, null, TODAY)).toBe('al_dia');
    expect(creditStatus(0, '2026-01-01', TODAY)).toBe('pagado');
    const [row] = buildCreditRows([sale(1, 'c1', 10, {}, '2026-12-20')], [], TODAY);
    expect(row).toMatchObject({ status: 'vencido', daysOverdue: 2 });
  });
  it('ignora ventas anuladas o sin fiado y agrupa por tienda', () => {
    const rows = buildCreditRows([
      sale(1, 'c1', 100), sale(2, 'c2', 300, { store_id: 'otra' }), sale(3, 'c3', 50, { status: 'cancelled' }),
      sale(4, 'c4', 70, { credit: null }), sale(5, 'c5', 200, {}, '2026-12-01'),
    ], [], TODAY);
    expect(rows.map(r => r.creditId)).toEqual(['c5', 'c2', 'c1']); // vencido primero, luego por vencimiento y venta reciente
    const groups = groupCreditsByStore(rows);
    expect(groups.map(g => [g.storeId, g.balance, g.overdue, g.open])).toEqual([[MOCK_STORES[0].id, 300, 200, 2], ['otra', 300, 0, 1]]);
  });
});

describe('reglas del abono', () => {
  const row = { balance: 4_000_000, date: '2026-12-20' };
  const input = (amount: number, date?: string, note?: string) => ({ creditId: 'c1', amount, date, note });
  it('acepta hasta el saldo exacto', () => {
    expect(creditPaymentError(input(4_000_000), row, TODAY)).toBeNull();
    expect(creditPaymentError(input(1), row, TODAY)).toBeNull();
  });
  it('bloquea mayor al saldo, cero, negativo, decimal y NaN', () => {
    expect(creditPaymentError(input(4_000_001), row, TODAY)).toMatch(/mayor que el saldo/);
    for (const bad of [0, -5, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) expect(creditPaymentError(input(bad), row, TODAY)).toMatch(/mayor que cero/);
  });
  it('bloquea fiado pagado, fecha futura, anterior al fiado o inválida, y nota larga', () => {
    expect(creditPaymentError(input(1), { ...row, balance: 0 }, TODAY)).toMatch(/ya está pagado/);
    expect(creditPaymentError(input(1, '2026-12-23'), row, TODAY)).toMatch(/futura/);
    expect(creditPaymentError(input(1, '2026-12-19'), row, TODAY)).toMatch(/anterior al fiado/);
    expect(creditPaymentError(input(1, '2026-02-31'), row, TODAY)).toMatch(/no es válida/);
    expect(creditPaymentError(input(1, 'ayer'), row, TODAY)).toMatch(/no es válida/);
    expect(creditPaymentError(input(1, undefined, 'x'.repeat(301)), row, TODAY)).toMatch(/nota/);
  });
  it('paidAt: hoy = ahora; otro día = mediodía de Bogotá', () => {
    const now = new Date('2026-12-22T20:00:00Z');
    expect(paidAtFor(undefined, now)).toBe('2026-12-22T15:00:00-05:00');
    expect(paidAtFor('2026-12-22', now)).toBe('2026-12-22T15:00:00-05:00');
    expect(paidAtFor('2026-12-20', now)).toBe('2026-12-20T12:00:00-05:00');
  });
});

describe('creditPayments en la jornada', () => {
  const worker = { id: 'w1', name: 'Andrés', role: 'Vendedor' };
  const now = new Date('2026-12-22T20:00:00Z');
  const build = (payments: CreditPaymentRecord[], sales: SaleDetail[] = [], capabilities = ALL_CAPABILITIES) =>
    buildMobileWorkdays({
      worker, reports: [], stores: MOCK_STORES, now, capabilities, creditPayments: payments,
      sales: sales.map(s => ({ sale: s, barcodes: { 1: '7700000000043' } })),
    });

  it('formato exacto del contrato (sin campos extra) y valida', () => {
    const [day] = build([pay('p1', 'c1', 1_000_000, { note: ' Abono en tienda ' })]);
    expect(day.creditPayments).toEqual([{
      id: 'p1', creditId: 'c1', amount: 1_000_000, method: 'cash', paidAt: '2026-12-21T10:00:00-05:00', note: 'Abono en tienda',
    }]);
    expect(Object.keys(toExportCreditPayment(pay('p2', 'c1', 5)))).toEqual(['id', 'creditId', 'amount', 'method', 'paidAt']);
    expect(day.sales).toEqual([]);
    expect(validateWorkday(day).errors).toEqual([]);
  });
  it('fiado que sale ahora: el abono viaja en la MISMA jornada que su fiado (nunca antes)', () => {
    const days = build([pay('p1', 'c1', 1_000_000, { paidAt: '2026-12-22T13:00:00.000Z' })], [sale(1, 'c1', 15_000_000)]);
    expect(days).toHaveLength(1);
    expect(days[0].creditSales?.map(c => c.id)).toEqual(['c1']);
    expect(days[0].creditPayments?.map(p => p.id)).toEqual(['p1']);
    expect(validateWorkday(days[0]).errors).toEqual([]);
  });
  it('fiado ya enviado: el abono va en la jornada de su día', () => {
    const [day] = build([pay('p1', 'c1', 1_000_000)]);
    expect(day.shift.opened_at.slice(0, 10)).toBe('2026-12-21');
    expect(day.creditSales).toBeUndefined();
  });
  it('sin la capacidad fiados no se emite nada', () => {
    expect(build([pay('p1', 'c1', 1)], [], NO_CAPABILITIES)).toEqual([]);
  });
  it('máximo 500 por jornada; el resto queda para el siguiente envío', () => {
    const many = Array.from({ length: 502 }, (_, i) => pay(`p${i}`, 'c1', 1));
    const [day] = build(many);
    expect(day.creditPayments).toHaveLength(500);
  });
  it('validateWorkday rechaza abonos mal formados o repetidos', () => {
    const [day] = build([pay('p1', 'c1', 1)]);
    const bad = { ...day, creditPayments: [day.creditPayments![0], { ...day.creditPayments![0] }, { id: 'x', creditId: '', amount: 0, method: 'oro', paidAt: 'no' }] };
    const { errors } = validateWorkday(bad);
    expect(errors.join('|')).toMatch(/Abono repetido: p1/);
    expect(errors.join('|')).toMatch(/falta creditId/);
    expect(errors.join('|')).toMatch(/mayor que cero/);
    expect(errors.join('|')).toMatch(/método inválido/);
    expect(errors.join('|')).toMatch(/paidAt/);
  });
});
