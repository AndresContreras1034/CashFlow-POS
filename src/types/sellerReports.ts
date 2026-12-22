import type { ReturnReason } from './returns';

export type SellerReportStatus = 'pendiente' | 'atendido' | 'descartado';

export interface SellerReportItem {
  product_id: string | null;
  name: string;
  quantity: number;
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
  reason_code: ReturnReason;
  note: string | null;
  status: SellerReportStatus;
  sale_return_id: number | null;
  handled_by: string | null;
  handled_at: string | null;
  handled_note: string | null;
  items: SellerReportItem[];
}

export interface SellerReportFilter {
  status?: SellerReportStatus;
  worker_id?: string;
  store?: string;
  date_from?: string;
  date_to?: string;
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
