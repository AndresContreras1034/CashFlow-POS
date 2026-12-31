/**
 * Inventario del celular visto POR PRODUCTO (una fila por producto, no por variante).
 * Todo lo que decide qué texto, qué etiqueta y qué filas salen vive aquí, en funciones puras,
 * para que la tarjeta («Stock bajo: 3») y la lista cuenten exactamente lo mismo.
 */
import type { StockStatus } from '../types';
import { formatAttributes } from './format';

/** Mínimo por defecto del celular (el dato viaja con cada producto aunque no se muestre). */
export const DEFAULT_STOCK_MIN = 5;

// ---------------------------------------------------------------------------
// Cantidades. UNICO punto donde se decide cómo se escribe una cantidad: cuando el celular venda
// fracciones (0,5; 0,125) en variantes con casilla «Caja», solo hay que cambiar `formatQuantity`.
// ---------------------------------------------------------------------------

const QUANTITY_FORMAT = new Intl.NumberFormat('es-CO', { maximumFractionDigits: 3 });

/** Cantidad para mostrar: entera hoy («12»); admite fracción hasta 3 decimales («0,125»). */
export const formatQuantity = (quantity: number): string => {
  if (!Number.isFinite(quantity)) return '0';
  const text = QUANTITY_FORMAT.format(quantity);
  return text === '-0' ? '0' : text;
};

/** «1 unidad», «12 unidades», «0,5 cajas»: singular solo con exactamente 1. */
export const quantityWithUnit = (quantity: number, singular: string, plural: string): string =>
  `${formatQuantity(quantity)} ${quantity === 1 ? singular : plural}`;

// ---------------------------------------------------------------------------
// Estado: agotado / poco / disponible
// ---------------------------------------------------------------------------

/** Agotado: 0 o negativo. Poco: mayor que 0 y POR DEBAJO del mínimo. Disponible: el resto. */
export const classifyStock = (stock: number, min: number = DEFAULT_STOCK_MIN): StockStatus => {
  if (stock <= 0) return 'out_of_stock';
  if (stock < min) return 'low';
  return 'ok';
};

export const STATE_LABEL: Record<StockStatus, string> = {
  out_of_stock: 'Agotado',
  low: 'Poco',
  ok: 'Disponible',
};

/** Filtro de stock de la pantalla: '' = todo. */
export type StockFilterValue = '' | StockStatus;

export interface InventoryVariantView {
  id: number;
  /** Atributo real («Sabor: fresa»); nunca «Variante única». */
  title: string;
  stock: number;
  min: number;
  price: number;
}

export interface InventoryRow {
  id: number;
  name: string;
  /** Existencias en la unidad del producto (unidades; cajas si el producto ES la presentación). */
  stock: number;
  min: number;
  /** Precio de venta, en centavos. */
  price: number;
  /** Presentación que ES este producto (unidades por caja); null si es un producto normal. */
  packOf: number | null;
  /** Unidades de la presentación vendible más grande de este producto (null si no tiene). */
  perBox: number | null;
  /** Solo se despliega cuando hay VARIAS (con título real). Con una sola, el producto es la fila. */
  variants: InventoryVariantView[];
  /** Texto en minúscula para buscar (nombre y código; el código no se muestra). */
  search: string;
}

/** Estado del producto: agotado si todas sus variantes lo están; «poco» si alguna está baja o agotada. */
export const rowState = (row: Pick<InventoryRow, 'stock' | 'min' | 'variants'>): StockStatus => {
  if (row.variants.length <= 1) return classifyStock(row.stock, row.min);
  const states = row.variants.map(variant => classifyStock(variant.stock, variant.min));
  if (states.every(state => state === 'out_of_stock')) return 'out_of_stock';
  return states.some(state => state !== 'ok') ? 'low' : 'ok';
};

export const matchesFilter = (row: InventoryRow, filter: StockFilterValue): boolean =>
  filter === '' || rowState(row) === filter;

export interface StockCounts { low: number; out: number; }

/** Lo que dicen las tarjetas. Cuenta PRODUCTOS y usa la misma regla que `matchesFilter`. */
export const countStates = (rows: InventoryRow[]): StockCounts => {
  let low = 0;
  let out = 0;
  for (const row of rows) {
    const state = rowState(row);
    if (state === 'out_of_stock') out += 1;
    else if (state === 'low') low += 1;
  }
  return { low, out };
};

// ---------------------------------------------------------------------------
// Textos de la fila
// ---------------------------------------------------------------------------

/** Nunca se muestra una existencia negativa. */
const shown = (stock: number): number => (stock > 0 ? stock : 0);

export interface StockText {
  /** «12 unidades» o «3 cajas». */
  main: string;
  /** «3 cajas + 4 unidades» (solo si el producto tiene presentación vendible y alcanza para una caja). */
  boxes: string | null;
}

/** Cajas enteras y unidades sueltas. Con fracciones las cajas siguen enteras y lo suelto lleva el decimal. */
export const splitBoxes = (units: number, perBox: number): { boxes: number; loose: number } => {
  const safe = shown(units);
  if (!(perBox > 1)) return { boxes: 0, loose: safe };
  const boxes = Math.floor(safe / perBox);
  return { boxes, loose: safe - boxes * perBox };
};

export const describeStock = (row: Pick<InventoryRow, 'stock' | 'packOf' | 'perBox'>): StockText => {
  if (row.packOf) return { main: quantityWithUnit(shown(row.stock), 'caja', 'cajas'), boxes: null };
  const main = quantityWithUnit(shown(row.stock), 'unidad', 'unidades');
  if (!row.perBox) return { main, boxes: null };
  const { boxes, loose } = splitBoxes(row.stock, row.perBox);
  if (boxes === 0) return { main, boxes: null };
  const boxText = quantityWithUnit(boxes, 'caja', 'cajas');
  return { main, boxes: loose > 0 ? `${boxText} + ${quantityWithUnit(loose, 'unidad', 'unidades')}` : boxText };
};

/** Título de una variante: su atributo real; si no tiene, «Opción N» (jamás «Variante única»). */
export const variantTitle = (attributes: Record<string, unknown> | null | undefined, position: number): string => {
  const text = attributes ? formatAttributes(attributes) : '';
  return text || `Opción ${position + 1}`;
};

/** Mensaje cuando una tarjeta no tiene productos. */
export const emptyMessage = (filter: StockFilterValue, searching: boolean): { title: string; hint: string } => {
  const where = searching ? ' con esa búsqueda' : '';
  if (filter === 'out_of_stock') return { title: `No hay productos agotados${where}`, hint: 'Todo lo que buscaste tiene existencias.' };
  if (filter === 'low') return { title: `No hay productos con stock bajo${where}`, hint: 'Nada está por acabarse.' };
  if (filter === 'ok') return { title: `No hay productos disponibles${where}`, hint: 'Prueba quitando el filtro.' };
  if (searching) return { title: 'No se encontraron productos', hint: 'Prueba con otra búsqueda.' };
  return { title: 'Aún no hay productos', hint: 'En el celular aparecen solos cuando el PC publique el inventario.' };
};

// ---------------------------------------------------------------------------
// Construir y ordenar filas
// ---------------------------------------------------------------------------

export interface InventorySource {
  id: number;
  barcode: string;
  name: string;
  price: number;
  stock: number;
  /** Unidades base que trae la presentación (>1); 1 o ausente = producto normal. */
  units?: number | null;
  /** Código del producto base cuando este producto es una presentación. */
  base_barcode?: string | null;
}

/** Una fila por producto. En el celular cada producto del catálogo tiene una única variante: no se lista. */
export function buildInventoryRows(products: readonly InventorySource[], min: number = DEFAULT_STOCK_MIN): InventoryRow[] {
  const biggestPack = new Map<string, number>();
  for (const product of products) {
    const units = product.units ?? 1;
    if (units > 1 && product.base_barcode) {
      biggestPack.set(product.base_barcode, Math.max(biggestPack.get(product.base_barcode) ?? 0, units));
    }
  }
  return products.map(product => {
    const units = product.units ?? 1;
    return {
      id: product.id,
      name: product.name,
      stock: product.stock,
      min,
      price: product.price,
      packOf: units > 1 && product.base_barcode ? units : null,
      perBox: biggestPack.get(product.barcode) ?? null,
      variants: [],
      search: `${product.name} ${product.barcode}`.toLocaleLowerCase('es'),
    };
  });
}

export const searchRows = (rows: InventoryRow[], query: string): InventoryRow[] => {
  const text = query.trim().toLocaleLowerCase('es');
  return text ? rows.filter(row => row.search.includes(text)) : rows;
};

const ORDER: Record<StockStatus, number> = { out_of_stock: 0, low: 1, ok: 2 };

/**
 * Por nombre (A–Z o Z–A). Con un filtro de stock activo salen primero los más agotados
 * (primero agotado, luego poco; dentro de cada grupo, menos existencias primero y luego por nombre).
 */
export function sortRows(rows: InventoryRow[], dir: 'asc' | 'desc', worstFirst: boolean): InventoryRow[] {
  const byName = (a: InventoryRow, b: InventoryRow) =>
    a.name.localeCompare(b.name, 'es') * (dir === 'desc' ? -1 : 1);
  return [...rows].sort((a, b) => {
    if (worstFirst) {
      const diff = ORDER[rowState(a)] - ORDER[rowState(b)] || shown(a.stock) - shown(b.stock);
      if (diff) return diff;
    }
    return byName(a, b);
  });
}

/** Con una tarjeta activa, un producto con varias variantes enseña solo las que están bajas o agotadas. */
export const visibleVariants = (row: InventoryRow, filter: StockFilterValue): InventoryVariantView[] => {
  if (filter !== 'low' && filter !== 'out_of_stock') return row.variants;
  return row.variants.filter(variant => classifyStock(variant.stock, variant.min) !== 'ok');
};
