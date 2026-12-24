import type { PriceWarning } from '../services/workdayImport.service';

/** Cómo nombrar el producto en un aviso de precio: su nombre; el código de barras solo si el archivo no trae nombre (ADM-20). */
export function priceProduct(warning: Pick<PriceWarning, 'product_name' | 'barcode'>): string {
  const name = warning.product_name?.trim();
  return name ? `«${name}»` : warning.barcode;
}
