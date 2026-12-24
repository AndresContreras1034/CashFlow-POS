import { describe, expect, it } from 'vitest';
import { priceProduct } from './priceWarning';

describe('priceProduct', () => {
  it('prefiere el nombre al código de barras', () => {
    expect(priceProduct({ product_name: 'Gomitas x 24', barcode: '7701' })).toBe('«Gomitas x 24»');
  });
  it('sin nombre (archivos viejos) cae al código', () => {
    expect(priceProduct({ barcode: '7701' })).toBe('7701');
    expect(priceProduct({ product_name: '  ', barcode: '7701' })).toBe('7701');
    expect(priceProduct({ product_name: null, barcode: '7701' })).toBe('7701');
  });
});
