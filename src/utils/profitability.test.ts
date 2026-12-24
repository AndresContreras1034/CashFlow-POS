import { describe, expect, it } from 'vitest';
import type { ProfitabilityReport, ProfitRow } from '../services/receivables.service';
import { advice, profitabilityCsv, profitHeadline } from './profitability';

const row: ProfitRow = {
  variant_id: 1, product_name: 'Estrella', attributes: null, category_name: 'Dulces', units_milli: 15000, revenue: 15000, profit: 12000, costed_revenue: 15000,
  uncosted_units_milli: 0, margin_bps: 8000, profit_per_unit: 800, share_bps: 8633, class: 'A', avg_sold_cost: 200, cost_now: 200, cost_drift: 0, cost_drift_bps: 0, sells_much_earns_little: false,
};
const report: ProfitabilityReport = { date_from: '2026-12-01', date_to: '2026-12-31', total_revenue: 15000, total_profit: 12000, uncosted_units_milli: 0, class_a: 1, class_b: 0, class_c: 0, rows: [row], review_price: [], truncated: false };

describe('rentabilidad', () => {
  it('dice cuánto ganaste y cuántos productos te dejaron el grueso', () => {
    expect(profitHeadline(report, 0)).toContain('1 producto te dejó el 80 %');
    expect(profitHeadline({ ...report, rows: [] }, 0)).toBe('No hay ventas en este período.');
  });

  it('da una acción según el caso', () => {
    expect(advice(row)).toBeNull();
    expect(advice({ ...row, cost_drift_bps: 4000 })).toContain('El costo subió');
    expect(advice({ ...row, sells_much_earns_little: true })).toContain('gana poco');
    expect(advice({ ...row, class: 'None', profit: -5 })).toContain('sin ganancia');
    expect(advice({ ...row, costed_revenue: 0, uncosted_units_milli: 3000, class: 'None' })).toContain('Registra su costo');
  });

  it('el CSV trae todos los productos', () => {
    const csv = profitabilityCsv(report, 0);
    expect(csv.rows).toHaveLength(1);
    expect(csv.rows[0][2]).toBe('A');
    expect(csv.filename).toBe('rentabilidad-2026-12-01_2026-12-31.csv');
  });
});
