import { describe, expect, it } from 'vitest';
import {
  baseUnits, computePrice, describeStock, fractionUnits, groupByVariant, hasDuplicateUnits,
  parsePackUnits, percentToBps, presentationChip, stockInPresentations, suggestBarcode,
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

  it('porcentaje a puntos base sin flotantes', () => {
    expect(percentToBps('-5,25')).toBe(-525);
    expect(percentToBps('0')).toBe(0);
    expect(percentToBps('abc')).toBeNull();
  });

  it('las unidades de la caja son obligatorias, de 2 a 100000', () => {
    expect(parsePackUnits('12')).toBe(12);
    expect(parsePackUnits('')).toBeNull();
    expect(parsePackUnits('0')).toBeNull();
    expect(parsePackUnits('1')).toBeNull();
    expect(parsePackUnits('100001')).toBeNull();
    expect(parsePackUnits('1.5')).toBeNull();
  });

  it('describe el stock en unidades con equivalentes', () => {
    const caja = { kind: 'caja', name: 'Caja', units: 12 } as const;
    const media = { kind: 'media', name: 'Media caja', units: 6 } as const;
    expect(describeStock(96, []).short).toBe('96 u');
    expect(describeStock(96, []).equivalents).toEqual([]);
    const d = describeStock(96, [caja, media]);
    expect(d.units).toBe('96 unidades');
    expect(d.equivalents).toEqual(['= 8 cajas de 12', '= 16 medias cajas de 6']);
    expect(d.short).toBe('96 u · 8 cajas · 16 medias cajas');
    expect(describeStock(12, [caja]).equivalents).toEqual(['= 1 caja de 12']);
    expect(describeStock(1, [caja]).units).toBe('1 unidad');
    expect(describeStock(5, [caja]).equivalents).toEqual(['= 0 cajas de 12']);
    expect(describeStock(-1, [caja]).equivalents).toEqual(['= -1 cajas de 12']);
  });

  it('chip, agrupación y duplicados', () => {
    expect(presentationChip({ name: ' Caja ', units: 12 })).toBe('Caja ×12');
    const g = groupByVariant([{ variant_id: 1, a: 1 }, { variant_id: 2, a: 2 }, { variant_id: 1, a: 3 }]);
    expect(g.get(1)?.length).toBe(2);
    expect(g.get(3)).toBeUndefined();
    const items = [{ id: 1, units: 12, is_active: true }, { id: 2, units: 6, is_active: false }];
    expect(hasDuplicateUnits(items, 12)).toBe(true);
    expect(hasDuplicateUnits(items, 12, 1)).toBe(false);
    expect(hasDuplicateUnits(items, 6)).toBe(false);
  });
});
