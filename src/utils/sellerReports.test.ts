import { describe, expect, it } from 'vitest';
import type { SellerReport } from '../types/sellerReports';
import { buildSuggestion, normalizeName, suggestedQuantity, totalUnits } from './sellerReports';

const report: SellerReport = {
  id: 1, report_id: 'u', worker_id: 'w1', worker_name: 'Andrés', store_id: 'TDA:5',
  store_name: 'La Esquina', customer_id: 5, report_date: '2026-12-22',
  reported_at: '2026-12-22T15:00:00Z', reason_code: 'damaged', note: null, status: 'pendiente',
  sale_return_id: null, handled_by: null, handled_at: null, handled_note: null,
  items: [{ product_id: null, name: 'Gomitas 80 g', quantity: 3 }, { product_id: null, name: 'Chicle', quantity: 2 }],
};

describe('informes de vendedores', () => {
  it('suma unidades', () => expect(totalUnits(report)).toBe(5));

  it('normaliza tildes y mayúsculas', () => expect(normalizeName('  CAFÉ  Molido ')).toBe('cafe molido'));

  it('sugiere cantidad solo si el nombre coincide y la limita a lo disponible', () => {
    const items = buildSuggestion(report).items;
    expect(suggestedQuantity('gomitas 80 G', items, 10)).toBe('3');
    expect(suggestedQuantity('Gomitas 80 g', items, 2)).toBe('2');
    expect(suggestedQuantity('Chocolatina', items, 10)).toBe('');
    expect(suggestedQuantity('', items, 10)).toBe('');
    expect(suggestedQuantity('Gomitas 80 g', items, 0)).toBe('');
  });

  it('la sugerencia lleva tienda, motivo y cliente solo si se conoce', () => {
    const suggestion = buildSuggestion(report);
    expect(suggestion.customer).toEqual({ id: 5, name: 'La Esquina' });
    expect(suggestion.reason).toBe('damaged');
    expect(buildSuggestion({ ...report, customer_id: null }).customer).toBeNull();
  });
});
