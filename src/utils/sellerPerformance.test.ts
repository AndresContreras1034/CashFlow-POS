import { describe, expect, it } from 'vitest';
import type { SellerRow } from '../services/receivables.service';
import { sellerInsights, sellersCsv, worstIndex } from './sellerPerformance';

const base: SellerRow = {
  worker_id: 'ana', worker_name: 'Ana', sales: 1_000_000, tickets: 10, average_ticket: 100_000, returns: 0, net_sales: 1_000_000,
  return_rate_bps: 0, credit: 0, credit_bps: 0, discounts: 0, discount_bps: 0, visits: 10, visits_invoiced: 5, effectiveness_bps: 5_000,
  cash_difference: 0, cash_shifts: 1, days_with_sales: 5, sales_by_weekday: [0, 0, 0, 0, 0, 0, 0],
};
const pedro: SellerRow = { ...base, worker_id: 'pedro', worker_name: 'Pedro', returns: 150_000, net_sales: 850_000, return_rate_bps: 1_500, effectiveness_bps: 2_000 };
const luis: SellerRow = { ...base, worker_id: 'luis', worker_name: 'Luis', return_rate_bps: 500, effectiveness_bps: 4_000 };
const pc: SellerRow = { ...base, worker_id: '', worker_name: 'Sin vendedor (PC)', return_rate_bps: 9_000, effectiveness_bps: null };

describe('rendimiento por vendedor', () => {
  it('resalta al que devuelve mucho más que los demás, sin contar la fila del PC', () => {
    const messages = sellerInsights([base, pedro, luis, pc]);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain('Pedro devuelve más que los demás');
    expect(messages[0]).toContain('15,0 %');
  });

  it('no compara con una sola persona y avisa de faltantes de caja', () => {
    expect(sellerInsights([pedro, pc])).toEqual([]);
    expect(sellerInsights([base, { ...luis, return_rate_bps: 0, cash_difference: -200 }])).toEqual(['Luis tiene faltantes de caja en el período.']);
  });

  it('marca el peor valor de cada columna solo entre personas', () => {
    expect(worstIndex([base, pedro, luis, pc], row => row.return_rate_bps, true)).toBe(1);
    expect(worstIndex([base, pedro, luis, pc], row => row.effectiveness_bps, false)).toBe(1);
    expect(worstIndex([pedro, pc], row => row.return_rate_bps, true)).toBeNull();
  });

  it('el CSV lleva porcentajes y deja vacío lo que no aplica al PC', () => {
    const csv = sellersCsv({ date_from: '2026-12-01', date_to: '2026-12-23', sellers: [pedro, pc] }, 0);
    expect(csv.filename).toBe('rendimiento-vendedores-2026-12-01_2026-12-23.csv');
    expect(csv.rows[0][6]).toBe('15,00');
    expect(csv.rows[1][15]).toBe('');
  });
});
