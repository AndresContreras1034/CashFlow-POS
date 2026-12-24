import { describe, expect, it } from 'vitest';
import type { DiscountsReport } from '../services/receivables.service';
import { discountsCsv, discountsHeadline, highSellers } from './discountsReport';

const report: DiscountsReport = {
  date_from: '2026-12-01', date_to: '2026-12-31', total_discount: 50000, total_subtotal: 1000000, discount_bps: 500, courtesy_count: 2, courtesy_value: 30000, courtesy_cost: 18000,
  rows: [
    { worker_id: 'beto', worker_name: 'Beto', tickets: 10, subtotal: 400000, discount: 40000, discount_bps: 1000, courtesy_count: 1, courtesy_value: 10000, high: true },
    { worker_id: 'ana', worker_name: 'Ana', tickets: 20, subtotal: 600000, discount: 10000, discount_bps: 167, courtesy_count: 1, courtesy_value: 20000, high: false },
  ],
};

describe('descuentos y regalos', () => {
  it('resume en una frase y señala a quien se pasa', () => {
    expect(discountsHeadline(report, 0)).toContain('regalaste 2 ventas');
    expect(highSellers(report)).toEqual(['Beto da descuentos muy por encima del resto del equipo: conviene conversarlo.']);
    expect(discountsHeadline({ ...report, total_subtotal: 0, courtesy_count: 0, rows: [] }, 0)).toBe('No hay ventas en este período.');
  });

  it('el CSV trae una fila por vendedor', () => {
    const csv = discountsCsv(report, 0);
    expect(csv.rows).toHaveLength(2);
    expect(csv.rows[0][4]).toBe('10,00');
  });
});
