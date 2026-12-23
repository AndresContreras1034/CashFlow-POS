import { describe, expect, it } from 'vitest';
import type { SellerReport } from '../types/sellerReports';
import {
  acceptedUnits,
  buildSuggestion,
  normalizeName,
  suggestedQuantity,
  summaryToCsv,
  totalUnits,
  unmappedItems,
} from './sellerReports';

const report: SellerReport = {
  id: 1, report_id: 'u', worker_id: 'w1', worker_name: 'Andrés', store_id: 'TDA:5',
  store_name: 'La Esquina', customer_id: 5, report_date: '2026-12-22',
  reported_at: '2026-12-22T15:00:00Z', reason_code: 'damaged', note: null, status: 'pendiente',
  sale_return_id: null, handled_by: null, handled_at: null, handled_note: null,
  validation_status: 'por_validar', validated_by: null, validated_at: null, validation_note: null,
  stock_applied: false,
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


describe('validación de devoluciones', () => {
  const report = {
    items: [
      { id: 1, product_id: '1', name: 'A', quantity: 4, accepted_qty: 3, variant_id: 7 },
      { id: 2, product_id: null, name: '=cmd', quantity: 2, accepted_qty: null, variant_id: null },
    ],
  };

  it('cuenta lo aceptado y señala lo que no existe en el inventario', () => {
    expect(acceptedUnits(report)).toBe(3);
    expect(unmappedItems(report).map(item => item.name)).toEqual(['=cmd']);
  });

  it('el CSV del informe neutraliza fórmulas', () => {
    const row = {
      key: 'k', label: '=cmd', reports: 1, declared_units: 2, pending_units: 2, accepted_units: 0,
      rejected_units: 0, declared_value: 20000, pending_value: 20000, accepted_value: 0, unmapped_units: 2,
    };
    const csv = summaryToCsv('Producto', [row], r => r.label);
    expect(csv.split('\n')[1].startsWith("'=cmd")).toBe(true);
    expect(csv.split('\n')[1]).toContain('200');
  });
});
