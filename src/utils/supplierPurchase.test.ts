import { describe, expect, it } from 'vitest';
import {
  addDays,
  parsePurchaseQuantity,
  validateDraft,
  type DraftLine,
} from './supplierPurchase';

const row = (over: Partial<DraftLine> = {}): DraftLine => ({
  variantId: 1,
  name: 'Gomitas',
  detail: '',
  stock: 0,
  quantity: '3',
  unitCost: '1500',
  ...over,
});

describe('parsePurchaseQuantity', () => {
  it('acepta enteros de 1 a 100000', () => {
    expect(parsePurchaseQuantity('1')).toBe(1);
    expect(parsePurchaseQuantity(' 100000 ')).toBe(100000);
  });
  it('rechaza cero, negativos, decimales y texto', () => {
    for (const bad of ['0', '-1', '2.5', '', 'abc', '100001']) {
      expect(parsePurchaseQuantity(bad)).toBeNull();
    }
  });
});

describe('validateDraft', () => {
  it('calcula unidades y total en centésimas', () => {
    const result = validateDraft(
      [row(), row({ variantId: 2, quantity: '2', unitCost: '250' })],
      0,
    );
    expect(result.formError).toBeNull();
    expect(result.units).toBe(5);
    expect(result.total).toBe(3 * 150_000 + 2 * 25_000);
    expect(result.lines).toEqual([
      { variant_id: 1, quantity: 3, unit_cost: 150_000 },
      { variant_id: 2, quantity: 2, unit_cost: 25_000 },
    ]);
  });

  it('respeta los decimales de la moneda sin errores de flotante', () => {
    const result = validateDraft([row({ quantity: '3', unitCost: '0.10' })], 2);
    expect(result.total).toBe(30);
    expect(validateDraft([row({ unitCost: '0.105' })], 2).lines).toBeNull();
    expect(validateDraft([row({ unitCost: '10.5' })], 0).lines).toBeNull();
  });

  it('permite costo 0 (bonificación) pero no vacío ni negativo', () => {
    expect(validateDraft([row({ unitCost: '0' })], 0).lines).not.toBeNull();
    expect(validateDraft([row({ unitCost: '' })], 0).errors[1]?.unitCost).toBeDefined();
    expect(validateDraft([row({ unitCost: '-5' })], 0).lines).toBeNull();
  });

  it('marca la fila con cantidad inválida y no entrega líneas', () => {
    const result = validateDraft([row({ quantity: '0' })], 0);
    expect(result.errors[1]?.quantity).toBeDefined();
    expect(result.lines).toBeNull();
  });

  it('exige al menos un producto', () => {
    const result = validateDraft([], 0);
    expect(result.formError).toBe('Agrega al menos un producto');
    expect(result.lines).toBeNull();
  });
});

describe('addDays', () => {
  it('suma días cruzando mes y año', () => {
    expect(addDays('2026-12-20', 15)).toBe('2027-01-04');
    expect(addDays('2026-02-27', 2)).toBe('2026-03-01');
    expect(addDays('2026-12-01', 0)).toBe('2026-12-01');
  });
});
