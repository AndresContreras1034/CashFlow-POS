import type { ReturnReason, SellerReportReason } from './returns';

export type SellerReportStatus = 'pendiente' | 'atendido' | 'descartado';

export type SellerReportKind = 'return' | 'regret';

/** Enlace del informe con una venta del PC: sin venta, esperándola, vinculada o que no cuadra. */
export type SaleLink = 'none' | 'pending' | 'linked' | 'mismatch';

export type ValidationStatus = 'por_validar' | 'accepted' | 'rejected' | 'adjusted' | 'legacy';

export interface SellerReportItem {
  id?: number | null;
  product_id: string | null;
  name: string;
  quantity: number;
  /** Unidades que el administrador aceptó; `null` = aún sin validar. */
  accepted_qty?: number | null;
  /** Producto del PC al que corresponde; `null` = sin equivalencia en el inventario. */
  variant_id?: number | null;
  variant_name?: string | null;
  units_per?: number | null;
  /** Unidades vendidas de este producto en la venta vinculada; `null` = sin venta vinculada. */
  sold_qty?: number | null;
}

export interface SellerReport {
  id: number;
  report_id: string;
  worker_id: string;
  worker_name: string;
  store_id: string | null;
  store_name: string;
  /** Cliente del PC al que corresponde la tienda, si se pudo deducir. */
  customer_id: number | null;
  report_date: string;
  reported_at: string;
  reason_code: SellerReportReason;
  note: string | null;
  status: SellerReportStatus;
  sale_return_id: number | null;
  handled_by: string | null;
  handled_at: string | null;
  handled_note: string | null;
  validation_status: ValidationStatus;
  validated_by: string | null;
  validated_at: string | null;
  validation_note: string | null;
  /** El stock ya volvió al inventario del PC por esta validación. */
  stock_applied: boolean;
  kind: SellerReportKind;
  /** Venta del PC a la que está atribuido (solo vale con `sale_link = 'linked'`). */
  sale_id: number | null;
  /** Factura de esa venta en el PC. */
  sale_number: string | null;
  /** Lo que declaró el celular: número local, factura, hora y total de la venta de origen. */
  sale_local_id: number | null;
  sale_invoice: string | null;
  sale_created_at: string | null;
  sale_total: number | null;
  sale_link: SaleLink;
  linked_by: string | null;
  linked_at: string | null;
  /** Ya existe la devolución de dinero hecha desde este informe. */
  money_returned: boolean;
  items: SellerReportItem[];
}

export interface SellerReportFilter {
  status?: SellerReportStatus;
  validation?: ValidationStatus;
  worker_id?: string;
  store?: string;
  date_from?: string;
  date_to?: string;
  kind?: SellerReportKind;
  sale_link?: SaleLink;
  sale_id?: number;
  product?: string;
  page?: number;
  page_size?: number;
}

export interface SellerReportList {
  data: SellerReport[];
  total: number;
  page: number;
  total_pages: number;
  pending_total: number;
  workers: { id: string; name: string }[];
}

export interface RejectedSellerReport {
  id: number;
  worker_name: string;
  export_id: string;
  report_id: string;
  reason: string;
  received_at: string;
}

export interface ResolveSellerReportInput {
  action: 'atendido' | 'descartado';
  note?: string;
  sale_return_id?: number;
  performed_by?: string;
}

/** Sugerencia que se pasa al formulario de devolución: no crea nada sola. */
export interface ReturnSuggestion {
  workerName: string;
  storeName: string;
  customer: { id: number; name: string } | null;
  reason: ReturnReason;
  note: string;
  items: { name: string; quantity: number }[];
}

export interface ValidateSellerReportInput {
  decision: 'accepted' | 'adjusted' | 'rejected';
  /** Solo con `adjusted`: unidades aceptadas por línea. */
  items?: { item_id: number; accepted_qty: number; discard?: boolean }[];
  note?: string;
  performed_by?: string;
  /** «Aceptar sin venta»: exige nota; no levanta el tope por venta. */
  accept_without_sale?: boolean;
}

/** Venta que se puede vincular a un informe. */
export interface CandidateSale {
  id: number;
  invoice: string | null;
  local_id: number | null;
  created_at: string;
  total: number;
  customer_id: number | null;
  customer_name: string | null;
  same_customer: boolean;
}

export interface ReturnsSummaryRow {
  key: string;
  label: string;
  reports: number;
  declared_units: number;
  pending_units: number;
  accepted_units: number;
  rejected_units: number;
  declared_value: number;
  pending_value: number;
  accepted_value: number;
  unmapped_units: number;
}

export interface ReturnsSummary {
  total: ReturnsSummaryRow;
  by_worker: ReturnsSummaryRow[];
  by_product: ReturnsSummaryRow[];
  by_reason: ReturnsSummaryRow[];
}
