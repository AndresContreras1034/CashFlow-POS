import { describe, expect, it } from 'vitest';
import type { ReturnsReport } from '../services/receivables.service';
import { lostHeadline, reasonLabel, returnsCsv } from './returnsReport';

const report: ReturnsReport = {
  date_from: '2026-12-01', date_to: '2026-12-31', total_value: 8000, total_tax: 0, total_units: 8, waste_value: 4000, lost_cost: 1100, waste_units_without_cost: 1,
  by_product: [{ variant_id: 1, product_name: 'Chocolate', attributes: null, units: 3, value: 3000, waste_units: 3, sold_milli: 20000, rate_bps: 1500 }],
  by_reason: [{ reason_code: 'damaged', units: 3, value: 3000 }], by_seller: [],
};

describe('devoluciones', () => {
  it('dice cuánto se perdió y traduce los motivos', () => {
    expect(lostHeadline(report, 0)).toContain('perdiste');
    expect(lostHeadline({ ...report, total_units: 0 }, 0)).toBe('No hubo devoluciones en este período.');
    expect(reasonLabel('store_closed')).toBe('Tienda cerrada');
    expect(reasonLabel('raro')).toBe('raro');
  });

  it('el CSV trae el porcentaje devuelto', () => {
    const csv = returnsCsv(report, 0);
    expect(csv.rows[0]).toEqual(['Chocolate', 3, '30', 3, '20', '15,00']);
    expect(csv.filename).toBe('devoluciones-2026-12-01_2026-12-31.csv');
  });
});
