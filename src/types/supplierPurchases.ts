/** Facturas de compra a proveedores (contrato con el módulo `supplier_purchases` de Rust). */

export type PurchasePaymentStatus = 'paid' | 'pending';
export type PurchaseStatus = 'confirmed' | 'voided';

export interface SupplierPurchase {
  id: number;
  supplier_id: number;
  supplier_name: string;
  invoice_number: string | null;
  purchased_on: string;
  payment_status: PurchasePaymentStatus;
  due_on: string | null;
  total: number;
  notes: string | null;
  status: PurchaseStatus;
  debt_id: number | null;
  created_by: string;
  created_at: string;
  voided_at: string | null;
  voided_by: string | null;
  void_reason: string | null;
  line_count: number;
}

export interface SupplierPurchaseItem {
  id: number;
  variant_id: number;
  product_name: string;
  attributes: unknown;
  quantity: number;
  unit_cost: number;
  line_total: number;
  cost_before: number;
  cost_after: number;
}

export interface SupplierPurchaseDetail {
  purchase: SupplierPurchase;
  items: SupplierPurchaseItem[];
  already_registered: boolean;
}

export interface PurchaseLineDto {
  variant_id: number;
  quantity: number;
  unit_cost: number;
}

export interface CreateSupplierPurchaseDto {
  idempotency_key: string;
  supplier_id: number;
  invoice_number?: string | null;
  purchased_on: string;
  payment_status: PurchasePaymentStatus;
  due_on?: string | null;
  notes?: string | null;
  lines: PurchaseLineDto[];
  created_by?: string;
}

export interface VoidSupplierPurchaseDto {
  reason: string;
  voided_by?: string;
}

export interface SupplierPurchaseFilterDto {
  supplier_id?: number;
  status?: PurchaseStatus;
  page?: number;
  page_size?: number;
}

export interface PurchaseVariantOption {
  variant_id: number;
  product_name: string;
  attributes: unknown;
  sku: string | null;
  barcode: string | null;
  stock: number;
  cost: number;
}
