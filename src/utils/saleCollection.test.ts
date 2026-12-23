import { describe, expect, it } from 'vitest';
import { collectionLabel, paymentLines } from './saleCollection';

const pay = (amount: number, extra: object = {}) => ({ id: 1, sale_id: 1, method: 'cash' as const, amount, ...extra });

describe('cobro en el historial', () => {
  it('venta nueva pagada: «Pagado», nunca «Efectivo»', () => {
    const sale = { payment_mode: 'paid' as const, payments: [pay(100, { declared: false })], credit: undefined };
    expect(collectionLabel(sale)).toBe('Pagado');
    expect(paymentLines(sale).map(line => line.label)).toEqual(['Pagado']);
  });
  it('fiado y mixto', () => {
    expect(collectionLabel({ payment_mode: 'credit', payments: [], credit: { id: 'c', amount: 50 } })).toBe('Fiado');
    const mixed = { payment_mode: 'mixed' as const, payments: [pay(60, { declared: false })], credit: { id: 'c', amount: 40 } };
    expect(collectionLabel(mixed)).toBe('Pagado + Fiado');
    expect(paymentLines(mixed).map(line => [line.label, line.amount])).toEqual([['Pagado', 60], ['Fiado', 40]]);
  });
  it('venta vieja con método: se queda con su método y sin etiqueta de cobro', () => {
    const old = { payments: [pay(100), pay(50, { id: 2, method: 'card' as const })], credit: undefined };
    expect(collectionLabel(old)).toBeNull();
    expect(paymentLines(old).map(line => line.label)).toEqual(['Efectivo', 'Tarjeta']);
  });
});
