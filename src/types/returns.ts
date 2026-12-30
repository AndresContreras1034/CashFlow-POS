export type ReturnReason = 'damaged' | 'expired' | 'order_error' | 'store_closed' | 'other';
/**
 * Motivo de un informe del vendedor: los de una devolución más `regret` («se arrepintió»).
 * `regret` NO existe como motivo de `sale_returns` (la devolución de dinero lo registra como «otro»).
 */
export type SellerReportReason = ReturnReason | 'regret';
export type ReturnDestination = 'restock' | 'waste';
export type ReturnStatus = 'confirmed' | 'voided';

export interface SaleReturn {
  id: number;
  sale_id: number;
  customer_id: number | null;
  customer_name: string | null;
  route_id: number | null;
  deliverer_id: number | null;
  deliverer_name: string | null;
  return_date: string;
  reason_code: ReturnReason;
  reason_note: string | null;
  status: ReturnStatus;
  /** Centésimas. */
  total_value: number;
  /** Dato histórico guardado; la app no usa IVA y no lo muestra. */
  total_tax: number;
  total_units: number;
  created_by: string;
  created_at: string;
  voided_at: string | null;
  void_reason: string | null;
  voided_by: string | null;
  /** Parte que bajó la deuda del fiado (centésimas). */
  credit_applied?: number;
}

export interface SaleReturnItem {
  id: number;
  sale_item_id: number;
  variant_id: number;
  quantity: number;
  destination: ReturnDestination;
  value: number;
  tax: number;
  product_name: string;
  sku: string | null;
  attributes: unknown;
}

export interface ReturnDetail extends SaleReturn {
  items: SaleReturnItem[];
}

export interface ReturnTotals {
  count: number;
  units: number;
  value: number;
  tax: number;
}

export interface ReturnListResponse {
  data: SaleReturn[];
  total: number;
  page: number;
  page_size: number;
  total_pages: number;
  totals: ReturnTotals;
}

export interface ReturnFilter {
  date_from?: string;
  date_to?: string;
  route_id?: number;
  deliverer_id?: number;
  reason_code?: ReturnReason;
  sale_id?: number;
  status?: ReturnStatus;
  page?: number;
  page_size?: number;
}

export interface ReturnItemInput {
  sale_item_id: number;
  quantity: number;
  destination: ReturnDestination;
}

export interface CreateReturnInput {
  idempotency_key: string;
  sale_id: number;
  route_id?: number | null;
  deliverer_id?: number | null;
  deliverer_name?: string | null;
  return_date: string;
  reason_code: ReturnReason;
  reason_note?: string | null;
  items: ReturnItemInput[];
  created_by?: string;
}

export interface ReturnableItem {
  sale_item_id: number;
  variant_id: number;
  product_name: string;
  sku: string | null;
  attributes: unknown;
  sold: number;
  returned: number;
  available: number;
}

export interface ReturnableSale {
  sale_id: number;
  customer_id: number | null;
  customer_name: string | null;
  created_at: string;
  total: number;
  status: string;
  returnable: boolean;
  blocked_reason: string | null;
  items: ReturnableItem[];
}

export interface ReturnPreview {
  lines: { sale_item_id: number; quantity: number; value: number; tax: number }[];
  total_value: number;
  total_tax: number;
  total_units: number;
}

export interface DevolucionesDelPeriodo {
  persona: number;
  desde: string;
  hasta: string;
  total_value: number;
  total_tax: number;
  total_units: number;
  return_count: number;
}

/** Ruta o entregador mostrados en los selectores (id numérico del módulo de entregas, como texto). */
export interface ReturnOption {
  id: string;
  name: string;
}

export interface OptionsResult {
  options: ReturnOption[];
  /** Aviso honesto cuando no hay nada que mostrar. */
  notice: string | null;
}
