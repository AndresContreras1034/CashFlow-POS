/**
 * QOE-01: «Repetir último pedido» de un negocio. Puro: arma las líneas del carrito con el stock y el
 * precio ACTUALES del catálogo y dice, en español, lo que no se pudo repetir o cambió.
 * No calcula importes de venta: solo entrega `CartLine` (los totales los sigue sacando `utils/cart.ts`).
 */
import type { Sale, SaleDetail, VariantWithProduct } from '../types';
import type { CartLine } from './cart';
import { formatMoney } from './format';

/** Páginas de 100 ventas que se revisan hacia atrás buscando la última del negocio (≈ 1.000 ventas). */
export const REPEAT_MAX_PAGES = 10;
export const REPEAT_PAGE_SIZE = 100;

export type SalesPager = (page: number, pageSize: number) => Promise<{ data: Pick<Sale, 'id' | 'store_id'>[]; total_pages: number }>;

/** Id de la venta completada más reciente del negocio (las páginas vienen de la más nueva a la más vieja). */
export async function findLastSaleIdOfStore(pager: SalesPager, storeId: string): Promise<number | null> {
  for (let page = 1; page <= REPEAT_MAX_PAGES; page += 1) {
    const result = await pager(page, REPEAT_PAGE_SIZE);
    const found = result.data.find(sale => sale.store_id === storeId);
    if (found) return found.id;
    if (page >= result.total_pages) return null;
  }
  return null;
}

export interface RepeatResult {
  lines: CartLine[];
  /** Un aviso por producto que no se pudo repetir igual (ya no hay, menos cantidad, cambió el precio…). */
  notes: string[];
}

const nameOf = (sale: SaleDetail, itemId: number, fallback: string) =>
  sale.item_names.find(name => name.item_id === itemId)?.product_name ?? fallback;

/**
 * Líneas de la venta anterior contra el catálogo de hoy:
 * - producto que ya no existe o no se vende → se omite y se avisa;
 * - sin stock → se omite; con menos stock que lo pedido → se baja a lo que hay (salvo `allow_negative`);
 * - precio distinto → se usa el actual y se avisa (antes → ahora);
 * - cantidades enteras: una cantidad no entera no se repite (hoy el carrito es entero);
 * - los descuentos de aquella venta NO se repiten.
 */
export function buildRepeatLines(sale: SaleDetail, catalog: readonly VariantWithProduct[]): RepeatResult {
  const byId = new Map(catalog.map(variant => [variant.id, variant]));
  const lines: CartLine[] = [];
  const notes: string[] = [];
  let hadDiscount = false;
  const merged = new Map<number, { quantity: number; unitPrice: number; itemId: number }>();
  for (const item of sale.items) {
    const previous = merged.get(item.variant_id);
    if (previous) previous.quantity += item.quantity;
    else merged.set(item.variant_id, { quantity: item.quantity, unitPrice: item.unit_price, itemId: item.id });
    if (item.discount > 0) hadDiscount = true;
  }
  for (const [variantId, old] of merged) {
    const variant = byId.get(variantId);
    const label = variant?.product_name ?? nameOf(sale, old.itemId, 'Un producto');
    if (!variant || variant.is_active === false) { notes.push(`${label}: ya no se vende, no se agregó.`); continue; }
    if (!Number.isInteger(old.quantity) || old.quantity < 1) { notes.push(`${label}: la cantidad anterior no es entera, agrégalo a mano.`); continue; }
    let quantity = old.quantity;
    if (!variant.allow_negative) {
      if (variant.stock < 1) { notes.push(`${label}: no hay en inventario, no se agregó.`); continue; }
      if (quantity > variant.stock) {
        notes.push(`${label}: pediste ${quantity} y solo hay ${variant.stock}; se agregó ${variant.stock}.`);
        quantity = variant.stock;
      }
    }
    if (variant.price !== old.unitPrice) {
      notes.push(`${label}: cambió el precio (${formatMoney(old.unitPrice)} → ${formatMoney(variant.price)}); se usa el actual.`);
    }
    lines.push({
      variant_id: variant.id,
      product_name: variant.product_name,
      attributes: variant.attributes,
      unit_price: variant.price,
      quantity,
      discount: 0,
      stock: variant.stock,
    });
  }
  if (hadDiscount && lines.length > 0) notes.push('Los descuentos del pedido anterior no se repiten.');
  return { lines, notes };
}
