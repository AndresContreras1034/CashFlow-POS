import { describe, expect, it } from 'vitest';
import type { PaymentMix } from '../services/receivables.service';
import { creditAlert, creditSentence, mixShares, paymentMixCsv } from './paymentMix';

const totals = { sales: 1000, tickets: 10, cash: 300, card: 100, transfer: 200, credit: 400 };
const mix: PaymentMix = { date_from: '2026-12-01', date_to: '2026-12-31', totals, overpaid: 0, credit_bps: 4000, credit_change_bps: 500, collected: 0, collection_bps: null, months: [{ month: '2026-12-01', totals, credit_bps: 4000 }] };

describe('mezcla de pago', () => {
  it('el reparto siempre suma 100 %', () => {
    const shares = mixShares({ ...totals, cash: 333, card: 333, transfer: 334, credit: 0 });
    expect(Object.values(shares).reduce((a, b) => a + b, 0)).toBe(1000);
    expect(mixShares({ sales: 0, tickets: 0, cash: 0, card: 0, transfer: 0, credit: 0 })).toEqual({ cash: 0, transfer: 0, card: 0, credit: 0 });
  });

  it('avisa cuando el fiado sube más de 3 puntos', () => {
    expect(creditSentence(mix)).toBe('El 40 % de lo vendido quedó fiado: 5 puntos más que el período anterior.');
    expect(creditAlert(mix)).toBe(true);
    expect(creditAlert({ ...mix, credit_change_bps: 100 })).toBe(false);
    expect(creditSentence({ ...mix, credit_bps: null })).toBe('No hay ventas en este período.');
  });

  it('el CSV cierra con el total', () => {
    const csv = paymentMixCsv(mix, 0);
    expect(csv.rows[csv.rows.length - 1][0]).toBe('Total');
    expect(csv.filename).toBe('mezcla-de-pago-2026-12-01_2026-12-31.csv');
  });
});
