import type {
  ReturnDestination,
  ReturnReason,
  ReturnStatus,
  SaleReturn,
  SellerReportReason,
} from '../types/returns';
import { toCsv, formatCsvAmount, type CsvCell } from './csv';

export const REASON_LABELS: Record<ReturnReason, string> = {
  damaged: 'Producto dañado',
  expired: 'Vencido',
  order_error: 'Error de pedido',
  store_closed: 'Tienda cerrada',
  other: 'Otro',
};

/** Motivos de los informes del vendedor: los de una devolución más el arrepentimiento. */
export const SELLER_REASON_LABELS: Record<SellerReportReason, string> = {
  ...REASON_LABELS,
  regret: 'Se arrepintió',
};

/** Etiqueta de un motivo de informe (tolera códigos que este PC aún no conoce). */
export const sellerReasonLabel = (code: string): string =>
  (SELLER_REASON_LABELS as Record<string, string>)[code] ?? code;

export const REASON_CODES = Object.keys(REASON_LABELS) as ReturnReason[];

export const DESTINATION_LABELS: Record<ReturnDestination, string> = {
  restock: 'Vuelve al stock',
  waste: 'Merma',
};

export const STATUS_LABELS: Record<ReturnStatus, string> = {
  confirmed: 'Confirmada',
  voided: 'Anulada',
};

/** El motivo «Otro» exige explicación (el backend lo valida también). */
export const reasonNeedsNote = (reason: ReturnReason): boolean => reason === 'other';

/** Cantidad tecleada → entero entre 0 y `max`, o null si no es válida. */
export function parseQuantity(text: string, max: number): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isSafeInteger(value) && value >= 0 && value <= max ? value : null;
}

/** Texto de ruta/entregador de una devolución, sin inventar nombres. */
export const deliveryLabel = (row: Pick<SaleReturn, 'route_id' | 'deliverer_id' | 'deliverer_name'>): string => {
  if (row.deliverer_name) return row.deliverer_name;
  if (row.deliverer_id) return 'Entregador sin nombre guardado';
  return '—';
};

export const CSV_HEADERS = [
  'Devolución', 'Fecha', 'Venta', 'Cliente', 'Entregador', 'Ruta (id)', 'Motivo', 'Nota',
  'Estado', 'Unidades', 'Valor',
];

export function returnsToCsv(rows: SaleReturn[], decimals: number): string {
  const body: CsvCell[][] = rows.map(row => [
    row.id,
    row.return_date,
    row.sale_id,
    row.customer_name ?? 'Consumidor final',
    row.deliverer_name ?? '',
    row.route_id ?? '',
    REASON_LABELS[row.reason_code],
    row.reason_note ?? '',
    STATUS_LABELS[row.status],
    row.total_units,
    formatCsvAmount(row.total_value, decimals),
  ]);
  return toCsv(CSV_HEADERS, body);
}
