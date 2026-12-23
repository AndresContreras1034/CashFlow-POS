/** Ediciones de ventas que el vendedor hizo en el celular (P3). Importes en centésimas. */
export type SaleEditStatus = 'applied' | 'en_revision' | 'orphan' | 'rejected' | 'superseded';
export type SaleEditReason = 'error' | 'discount' | 'payment' | 'other';

export interface SaleEditLineState {
  quantity: number;
  unit_price: number;
  discount: number;
}

export interface SaleEditChangeItem {
  barcode: string;
  name: string;
  kind: 'added' | 'removed' | 'changed';
  before: SaleEditLineState | null;
  after: SaleEditLineState | null;
}

export interface SaleEditFieldChange { before: number | string | null; after: number | string | null }

export interface SaleEditChanges {
  items: SaleEditChangeItem[];
  /** Solo los campos que cambiaron: `total`, `discount`, `paid`, `credit`, `notes`. */
  fields: Partial<Record<'total' | 'discount' | 'paid' | 'credit' | 'notes', SaleEditFieldChange>>;
  summary: string[];
}

export interface SaleEdit {
  id: number;
  device_id: string;
  edit_id: string;
  export_id: string;
  worker_id: string | null;
  worker_name: string | null;
  source_local_id: number;
  sale_id: number | null;
  sale_invoice: string | null;
  store_name: string | null;
  sale_total: number | null;
  revision: number;
  edited_at: string;
  reason_code: SaleEditReason;
  note: string | null;
  status: SaleEditStatus;
  status_note: string | null;
  /** Hecha antes de enviar la venta: solo informativa. */
  folded: boolean;
  period_closed: boolean;
  before_json: unknown;
  after_json: unknown;
  changes_json: SaleEditChanges | null;
  stock_delta: { variant_id: number; barcode: string; name: string; delta: number }[] | null;
  base_delta: number;
  estimated_commission_delta: number;
  decided_by: string | null;
  decided_at: string | null;
  received_at: string;
}

export type SaleEditFilterStatus = 'open' | 'rejected' | 'applied' | 'all';

export interface SaleEditFilter {
  status?: SaleEditFilterStatus | SaleEditStatus;
  sale_id?: number;
  worker_id?: string;
  limit?: number;
}

export interface ExportEditCounts {
  device_id: string;
  export_id: string;
  applied: number;
  folded: number;
  en_revision: number;
  rejected: number;
  orphan: number;
}
