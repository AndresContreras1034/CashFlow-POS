import { describe, expect, it } from 'vitest';
import { buildRestockRows, restockCsv, summarizeRestock, suggestedQuantity } from './restockOrder';
import type { StockImpactRow } from '../types/workforce';

const impact = (barcode: string, quantity: number, before: number | null): StockImpactRow => ({
  barcode, name: barcode, quantity, before, after: before === null ? null : before - quantity, known: before !== null, negative: true,
});

describe('suggestedQuantity', () => {
  it('aplica faltante x1.2 redondeado hacia arriba', () => {
    expect(suggestedQuantity(57)).toBe(69);
    expect(suggestedQuantity(10)).toBe(12);
    expect(suggestedQuantity(1)).toBe(2);
  });
  it('con mínimo de stock suma faltante + mínimo', () => {
    expect(suggestedQuantity(5, 20)).toBe(25);
  });
  it('ignora mínimo 0 o nulo y devuelve 0 sin faltante', () => {
    expect(suggestedQuantity(5, 0)).toBe(6);
    expect(suggestedQuantity(5, null)).toBe(6);
    expect(suggestedQuantity(0)).toBe(0);
    expect(suggestedQuantity(-3, 10)).toBe(0);
  });
});

describe('buildRestockRows', () => {
  const negative = [
    { barcode: 'A', name: 'Arequipe', stock: -3 },
    { barcode: 'B', name: 'Bocadillo', stock: -57 },
    { barcode: 'C', name: 'Cocada', stock: 4 },
  ];
  it('une negativos con la vista previa y ordena por faltante', () => {
    const rows = buildRestockRows(negative, [impact('B', 60, 3), impact('A', 5, 2)]);
    expect(rows.map(r => r.barcode)).toEqual(['B', 'A']);
    expect(rows[0]).toMatchObject({ before: 3, sold: 60, after: -57, shortfall: 57, suggested: 69 });
  });
  it('deja antes/vendidas en null si la vista previa no lo tiene', () => {
    const [row] = buildRestockRows([negative[0]], []);
    expect(row).toMatchObject({ before: null, sold: null, shortfall: 3, suggested: 4 });
  });
  it('usa mínimo de stock por código', () => {
    const [row] = buildRestockRows([negative[0]], [], { A: 10 });
    expect(row.suggested).toBe(13);
  });
});

describe('summarizeRestock y CSV', () => {
  const rows = buildRestockRows([{ barcode: 'B', name: 'Bocadillo', stock: -10 }, { barcode: 'A', name: 'Arequipe', stock: -5 }], []);
  it('totaliza y calcula el rango de fechas', () => {
    expect(summarizeRestock(rows, 7, ['2026-12-12', '2026-12-09', '2026-12-14'])).toEqual({
      products: 2, unitsToOrder: 18, shortfallUnits: 15, salesImported: 7, dateFrom: '2026-12-09', dateTo: '2026-12-14',
    });
    expect(summarizeRestock([], 0, [])).toMatchObject({ dateFrom: null, dateTo: null });
  });
  it('arma el CSV con nombre normalizado', () => {
    const csv = restockCsv(rows, 'Dulcería Ñ', '2026-12-15_10-00');
    expect(csv.filename).toBe('PedidoReponer_2026-12-15_10-00_Dulceria-N.csv');
    expect(csv.rows[0]).toEqual(['Bocadillo', 'B', null, null, -10, 10, 12]);
  });
});
