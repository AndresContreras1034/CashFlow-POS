/**
 * QOE-01: «Repetir último pedido» de un negocio. Puro: arma las líneas del carrito con el stock y el
 * precio ACTUALES del catálogo y dice, en español, lo que no se pudo repetir o cambió.
 * No calcula importes de venta: solo entrega `CartLine` (los totales los sigue sacando `utils/cart.ts`).
 */
import type { Sale, SaleDetail, VariantWithProduct } from '../types';
import { withMilli, type CartLine } from './cart';
import { formatMoney } from './format';
import { QTY_SCALE, formatQty } from './quantity';

/** Páginas de 100 ventas que se revisan hacia atrás buscando la última del negocio (≈ 1.000 ventas). */
export const REPEAT_MAX_PAGES = 10;
export const REPEAT_PAGE_SIZE = 100;

export type SalesPager = (page: number, pageSize: number) => Promise<{ data: Pick<Sale, 'id' | 'store_id'>[]; total_pages: number }>;

/** Id de la venta completada más reciente del negocio (las páginas vienen de la más nueva a la más vieja). */
export async function findLastSaleIdOfStore(pager: SalesPager, storeIds: string | readonly string[]): Promise<number | null> {
  const ids = new Set(typeof storeIds === 'string' ? [storeIds] : storeIds);
  for (let page = 1; page <= REPEAT_MAX_PAGES; page += 1) {
    const result = await pager(page, REPEAT_PAGE_SIZE);
    const found = result.data.find(sale => sale.store_id != null && ids.has(sale.store_id));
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
 * - cantidades enteras siempre; una cantidad FRACCIONARIA (`qty_milli`) se repite solo si el PC declara `fractionalSales`
 *   (`options.fractionalOn`) y la variante de hoy sigue siendo «Caja»; si no, se omite con aviso (nunca se redondea);
 * - los descuentos de aquella venta NO se repiten.
 */
export function buildRepeatLines(
  sale: SaleDetail,
  catalog: readonly VariantWithProduct[],
  options: { fractionalOn?: boolean; decimals?: number } = {},
): RepeatResult {
  const byId = new Map(catalog.map(variant => [variant.id, variant]));
  const lines: CartLine[] = [];
  const notes: string[] = [];
  let hadDiscount = false;
  // `milli`: milésimas de lo vendido (`qty_milli` donde lo hay; `quantity × 1000` donde no; NaN si la cantidad no es válida).
  const merged = new Map<number, { milli: number; unitPrice: number; itemId: number }>();
  for (const item of sale.items) {
    const milli = item.qty_milli ?? (Number.isInteger(item.quantity) ? item.quantity * QTY_SCALE : Number.NaN);
    const previous = merged.get(item.variant_id);
    if (previous) previous.milli += milli;
    else merged.set(item.variant_id, { milli, unitPrice: item.unit_price, itemId: item.id });
    if (item.discount > 0) hadDiscount = true;
  }
  for (const [variantId, old] of merged) {
    const variant = byId.get(variantId);
    const label = variant?.product_name ?? nameOf(sale, old.itemId, 'Un producto');
    if (!variant || variant.is_active === false) { notes.push(`${label}: ya no se vende, no se agregó.`); continue; }
    if (!Number.isSafeInteger(old.milli) || old.milli < 1) { notes.push(`${label}: la cantidad anterior no es entera, agrégalo a mano.`); continue; }
    const wasFractional = old.milli % QTY_SCALE !== 0;
    // Solo una variante «Caja» y con la capacidad del PC puede llevar fracciones; si no, todo entero como siempre.
    const canFraction = options.fractionalOn === true && variant.fractional === true;
    if (wasFractional && !canFraction) {
      notes.push(options.fractionalOn === true
        ? `${label}: la cantidad anterior era ${formatQty(old.milli)} y ahora se vende por unidades enteras; agrégalo a mano.`
        : `${label}: la cantidad anterior era ${formatQty(old.milli)} y el PC aún no admite fracciones; agrégalo a mano.`);
      continue;
    }
    let milli = old.milli;
    // Existencias en milésimas; sin fracciones solo cuentan las unidades enteras (como siempre).
    const have = canFraction ? variant.stock_milli ?? variant.stock * QTY_SCALE : variant.stock * QTY_SCALE;
    if (!variant.allow_negative) {
      if (have < (canFraction ? 1 : QTY_SCALE)) { notes.push(`${label}: no hay en inventario, no se agregó.`); continue; }
      if (milli > have) {
        notes.push(`${label}: pediste ${formatQty(milli)} y solo hay ${formatQty(have)}; se agregó ${formatQty(have)}.`);
        milli = have;
      }
    }
    if (variant.price !== old.unitPrice) {
      notes.push(`${label}: cambió el precio (${formatMoney(old.unitPrice)} → ${formatMoney(variant.price)}); se usa el actual.`);
    }
    const line: CartLine = {
      variant_id: variant.id,
      product_name: variant.product_name,
      attributes: variant.attributes,
      unit_price: variant.price,
      quantity: milli / QTY_SCALE,
      discount: 0,
      stock: variant.stock,
    };
    // Una variante «Caja» (con la capacidad encendida) lleva sus marcas; una entera queda exactamente como siempre.
    lines.push(canFraction
      ? withMilli({
        ...line, fractional: true, stock_milli: variant.stock_milli ?? variant.stock * QTY_SCALE,
        ...(options.decimals ? { decimals: options.decimals } : {}),
      }, milli)
      : line);
  }
  if (hadDiscount && lines.length > 0) notes.push('Los descuentos del pedido anterior no se repiten.');
  return { lines, notes };
}
