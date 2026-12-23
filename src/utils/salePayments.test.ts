import { describe, expect, it } from 'vitest';
import {
  UNSPECIFIED_PAYMENT_LABEL,
  paidAndCreditSummary,
  paymentMethodKey,
  paymentMethodLabel,
} from './salePayments';

const money = (minor: number) => `$${(minor / 100).toLocaleString('es-CO')}`;

describe('paymentMethodLabel / paymentMethodKey', () => {
  it('labels declared methods as always', () => {
    expect(paymentMethodLabel('cash')).toBe('Efectivo');
    expect(paymentMethodLabel('card')).toBe('Tarjeta');
    expect(paymentMethodLabel('transfer')).toBe('Transferencia');
  });

  it('labels the undeclared payment «Pagado (sin método)», never «Efectivo»', () => {
    expect(paymentMethodLabel('cash', true)).toBe('Pagado (sin método)');
    expect(UNSPECIFIED_PAYMENT_LABEL).toBe('Pagado (sin método)');
  });

  it('gives distinct keys to declared cash and undeclared cash', () => {
    expect(paymentMethodKey('cash')).not.toBe(paymentMethodKey('cash', true));
  });
});

describe('paidAndCreditSummary', () => {
  it('returns null for sales without credit (nothing changes for old sales)', () => {
    expect(paidAndCreditSummary({ payments: [{ amount: 100 }] }, money)).toBeNull();
    expect(paidAndCreditSummary({ payments: [{ amount: 100 }], credit_total: 0 }, money)).toBeNull();
  });

  it('shows «Pagado $X · Fiado $Y» for a mixed sale', () => {
    const text = paidAndCreditSummary(
      { payments: [{ amount: 10_000_00 }], credit_total: 5_000_00 },
      money,
    );
    expect(text).toBe('Pagado $10.000 · Fiado $5.000');
  });

  it('shows «Pagado $0 · Fiado $Y» for a sale entirely on credit', () => {
    expect(paidAndCreditSummary({ payments: [], credit_total: 15_000_00 }, money)).toBe(
      'Pagado $0 · Fiado $15.000',
    );
  });
});
