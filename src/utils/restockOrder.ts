// Pedido para reponer: lo que quedó en negativo tras importar jornadas.
// Sin proveedores ni compras sugeridas: es solo el faltante de inventario.
import type { CsvCell } from './csv';
import { fileName } from './fileNames';
import type { StockImpactRow } from '../types/workforce';

/** ÚNICO sitio donde se configura la regla de cantidad sugerida. */
export const RESTOCK_RULE = {
  /** Sin mínimo de stock: se pide faltante × 1.2 (redondeado hacia arriba). */
  marginFactor: 1.2,
} as const;

/**
 * Cantidad sugerida a pedir para un faltante (unidades que debe en negativo).
 * - Con mínimo de stock del producto (> 0): faltante + mínimo, para que
 *   tras reponer el producto quede justo en su mínimo.
 * - Sin mínimo: ceil(faltante × 1.2), es decir faltante + ~20 % de margen.
 * Faltante <= 0 → 0.
 */
export function suggestedQuantity(shortfall: number, minStock?: number | null): number {
  if (!Number.isFinite(shortfall) || shortfall <= 0) return 0;
  if (minStock != null && Number.isFinite(minStock) && minStock > 0) {
    return Math.ceil(shortfall + minStock);
  }
  // Redondeo a 6 decimales para evitar 10 × 1.2 = 12.000000000000002.
  return Math.ceil(Number((shortfall * RESTOCK_RULE.marginFactor).toFixed(6)));
}

export interface RestockRow {
  barcode: string;
  name: string;
  /** Stock antes de importar; null si no se conoce. */
  before: number | null;
  /** Unidades vendidas en la importación; null si no se conoce. */
  sold: number | null;
  /** Stock resultante (negativo). */
  after: number;
  shortfall: number;
  suggested: number;
}

export interface NegativeStockItem { barcode: string; name: string; stock: number }

/**
 * Arma las filas: el stock resultante real viene de `negative` (lo que devolvió
 * la importación); antes y vendidas, de la vista previa (`impact`).
 * Ordena por mayor faltante.
 */
export function buildRestockRows(
  negative: NegativeStockItem[],
  impact: StockImpactRow[],
  minStocks: Record<string, number | null | undefined> = {},
): RestockRow[] {
  const byBarcode = new Map(impact.map(row => [row.barcode, row]));
  return negative
    .filter(item => item.stock < 0)
    .map(item => {
      const row = byBarcode.get(item.barcode);
      const shortfall = -item.stock;
      return {
        barcode: item.barcode,
        name: item.name,
        before: row?.before ?? null,
        sold: row?.quantity ?? null,
        after: item.stock,
        shortfall,
        suggested: suggestedQuantity(shortfall, minStocks[item.barcode]),
      };
    })
    .sort((a, b) => b.shortfall - a.shortfall || a.name.localeCompare(b.name, 'es-CO'));
}

export interface RestockSummary {
  products: number;
  unitsToOrder: number;
  shortfallUnits: number;
  salesImported: number;
  dateFrom: string | null;
  dateTo: string | null;
}

export function summarizeRestock(rows: RestockRow[], salesImported: number, dates: string[]): RestockSummary {
  const sorted = [...dates].filter(Boolean).sort();
  return {
    products: rows.length,
    unitsToOrder: rows.reduce((sum, row) => sum + row.suggested, 0),
    shortfallUnits: rows.reduce((sum, row) => sum + row.shortfall, 0),
    salesImported,
    dateFrom: sorted[0] ?? null,
    dateTo: sorted[sorted.length - 1] ?? null,
  };
}

export const RESTOCK_HEADERS = ['Producto', 'Código', 'Stock antes', 'Vendidas', 'Stock resultante', 'Faltante', 'Cantidad sugerida'];

export function restockCsv(rows: RestockRow[], businessName: string | null | undefined, moment: string) {
  return {
    filename: fileName('PedidoReponer', moment, 'csv', businessName),
    headers: RESTOCK_HEADERS,
    rows: rows.map((row): CsvCell[] => [row.name, row.barcode, row.before, row.sold, row.after, row.shortfall, row.suggested]),
  };
}
