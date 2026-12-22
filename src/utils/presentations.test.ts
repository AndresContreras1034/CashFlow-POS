import { describe, expect, it } from 'vitest';
import {
  baseUnits, computePrice, fractionUnits, stockInPresentations, suggestBarcode,
} from './presentations';

describe('presentaciones', () => {
  it('las fracciones de caja solo dan unidades enteras', () => {
    expect(fractionUnits(12, 1, 2)).toBe(6);
    expect(fractionUnits(12, 1, 4)).toBe(3);
    expect(fractionUnits(10, 1, 4)).toBeNull();
    expect(fractionUnits(1, 1, 2)).toBeNull();
    expect(fractionUnits(12, 0, 2)).toBeNull();
    expect(fractionUnits(12.5, 1, 2)).toBeNull();
  });

  it('convierte a unidades base con control de rango', () => {
    expect(baseUnits(3, 6)).toBe(18);
    expect(baseUnits(0, 6)).toBeNull();
    expect(baseUnits(2_000_000_000, 2)).toBeNull();
  });

  it('el stock en presentaciones es el piso, también en negativo', () => {
    expect(stockInPresentations(30, 12)).toBe(2);
    expect(stockInPresentations(-1, 12)).toBe(-1);
  });

  it('calcula por unidad, por caja y respeta el precio manual', () => {
    expect(computePrice({ rule: 'unidad', unitPrice: 125000 }, 12, 0, 1)).toBe(1500000);
    expect(computePrice({ rule: 'unidad', unitPrice: 125000 }, 12, -500, 1)).toBe(1425000);
    expect(computePrice({ rule: 'unidad', unitPrice: 125000 }, 12, 300, 50000)).toBe(1550000);
    const box = { rule: 'caja', referencePrice: 1500000, referenceUnits: 12 } as const;
    expect(computePrice(box, 6, 0, 1)).toBe(750000);
    expect(computePrice(box, 3, 1000, 1)).toBe(412500);
    expect(computePrice({ rule: 'manual', price: 123457 }, 6, 500, 100)).toBe(123457);
  });

  it('redondea la mitad hacia arriba una sola vez', () => {
    const box = { rule: 'caja', referencePrice: 1001, referenceUnits: 4 } as const;
    expect(computePrice(box, 3, 0, 1)).toBe(751);
    expect(computePrice(box, 3, 0, 100)).toBe(800);
    expect(computePrice(box, 2, 0, 1)).toBe(501);
  });

  it('rechaza datos fuera de rango', () => {
    expect(computePrice({ rule: 'manual', price: -1 }, 6, 0, 1)).toBeNull();
    expect(computePrice({ rule: 'manual', price: 1 }, 1, 0, 1)).toBeNull();
    expect(computePrice({ rule: 'manual', price: 1 }, 6, 0, 0)).toBeNull();
    expect(computePrice({ rule: 'unidad', unitPrice: 1 }, 6, -9001, 1)).toBeNull();
  });

  it('sugiere un código solo si la variante tiene uno', () => {
    expect(suggestBarcode('7701', 6)).toBe('7701-X6');
    expect(suggestBarcode(null, 6)).toBe('');
  });
});
