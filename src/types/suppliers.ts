import type { DebtOverview } from './debts';

export type SupplierPriority = 'normal' | 'preferred' | 'urgent';

export const SUPPLIER_PRIORITIES: { value: SupplierPriority; label: string }[] = [
  { value: 'normal', label: 'Normal' },
  { value: 'preferred', label: 'Preferido' },
  { value: 'urgent', label: 'Urgente' },
];

export type SupplierDocumentType = 'NIT' | 'CC' | 'CE' | 'OTRO';

export const SUPPLIER_DOCUMENT_TYPES: SupplierDocumentType[] = ['NIT', 'CC', 'CE', 'OTRO'];

export interface Supplier {
  id: number;
  name: string;
  contact_name: string | null;
  document_type: SupplierDocumentType | null;
  document_number: string | null;
  phone: string | null;
  whatsapp: string | null;
  email: string | null;
  address: string | null;
  city: string | null;
  /** Plazo de pago acordado en días (0 = de contado). */
  payment_terms_days: number | null;
  /** Días que tarda en entregar un pedido. */
  lead_time_days: number | null;
  /** Texto libre, p. ej. «Lunes y jueves». */
  visit_days: string | null;
  priority: SupplierPriority;
  notes: string | null;
  is_active: boolean;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface SupplierOverview extends Supplier {
  category_count: number;
  variant_count: number;
  low_stock_count: number;
  out_of_stock_count: number;
}

export interface SupplierCategory {
  category_id: number;
  category_name: string;
}

export interface SupplierVariantLink {
  id: number;
  supplier_id: number;
  variant_id: number;
  supplier_sku: string | null;
  is_preferred: boolean;
  last_purchase_at: string | null;
  notes: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface SupplierVariantView extends SupplierVariantLink {
  product_name: string;
  attributes: Record<string, string>;
  sku: string | null;
  barcode: string | null;
  category_id: number;
  category_name: string;
  stock: number;
  stock_min: number;
  stock_status: 'ok' | 'low' | 'out_of_stock';
  variant_cost: number;
  variant_price: number;
}

export interface VariantSupplier {
  id: number;
  supplier_id: number;
  supplier_name: string;
  phone: string | null;
  whatsapp: string | null;
  supplier_sku: string | null;
  last_purchase_at: string | null;
  is_preferred: boolean;
}

export interface SupplierFields {
  name: string;
  contact_name: string | null;
  document_type: SupplierDocumentType | null;
  document_number: string | null;
  phone: string | null;
  whatsapp: string | null;
  email: string | null;
  address: string | null;
  city: string | null;
  payment_terms_days: number | null;
  lead_time_days: number | null;
  visit_days: string | null;
  priority: SupplierPriority;
  notes: string | null;
}

export interface CreateSupplierDto extends SupplierFields {
  created_by?: string | null;
}

export interface UpdateSupplierDto extends SupplierFields {
  updated_by?: string | null;
}

export interface SetSupplierActiveDto {
  is_active: boolean;
  updated_by?: string | null;
}

export interface SupplierFilterDto {
  search?: string;
  is_active?: boolean;
  priority?: SupplierPriority;
  page?: number;
  page_size?: number;
}

export interface SetSupplierCategoriesDto {
  category_ids: number[];
  updated_by?: string | null;
}

export interface LinkSupplierVariantDto {
  variant_id: number;
  supplier_sku?: string | null;
  is_preferred: boolean;
  notes?: string | null;
  created_by?: string | null;
}

export interface UpdateSupplierVariantDto {
  supplier_sku?: string | null;
  is_preferred: boolean;
  notes?: string | null;
  updated_by?: string | null;
}

export interface LinkableFilterDto {
  search?: string;
  category_id?: number;
  only_unassigned?: boolean;
  page?: number;
  page_size?: number;
}

export interface BulkLinkDto {
  variant_ids: number[];
  updated_by?: string | null;
}

export interface LinkableVariant {
  variant_id: number;
  product_id: number;
  product_name: string;
  brand: string | null;
  attributes: Record<string, string>;
  sku: string | null;
  barcode: string | null;
  category_name: string;
  stock: number;
  stock_min: number;
  variant_cost: number;
  linked_here: boolean;
  supplier_count: number;
}

export interface LinkablePage {
  data: LinkableVariant[];
  total: number;
  page: number;
  page_size: number;
  total_pages: number;
}

export interface LinkableIds {
  ids: number[];
  truncated: boolean;
}

export interface BulkLinkResult {
  requested: number;
  linked: number;
  already_linked: number;
}

export interface UnlinkSupplierVariantDto {
  updated_by?: string | null;
}

export interface SupplierVariantFilterDto {
  search?: string;
  only_preferred?: boolean;
  category_id?: number;
  include_inactive?: boolean;
  page?: number;
  page_size?: number;
}

export type RestockUrgency = 'out_of_stock' | 'critical' | 'low';

export interface SupplierContact {
  id: number;
  name: string;
  contact_name: string | null;
  phone: string | null;
  whatsapp: string | null;
  email: string | null;
  priority: SupplierPriority;
  lead_time_days: number | null;
  payment_terms_days: number | null;
  visit_days: string | null;
}

export interface RestockItem {
  variant_id: number;
  product_id: number;
  product_name: string;
  brand: string | null;
  attributes: Record<string, unknown>;
  sku: string | null;
  barcode: string | null;
  category_name: string;
  stock: number;
  stock_min: number;
  stock_status: 'low' | 'out_of_stock';
  units_sold_window: number;
  days_of_cover: number | null;
  urgency: RestockUrgency;
  suggested_qty: number;
  unit_cost: number | null;
  line_cost: number | null;
  supplier_sku: string | null;
  alternative_suppliers: number;
}

export interface RestockGroup {
  supplier: SupplierContact | null;
  items: RestockItem[];
  item_count: number;
  out_count: number;
  critical_count: number;
  suggested_units: number;
  estimated_cost: number;
  items_without_cost: number;
  top_urgency: RestockUrgency | null;
}

export interface RestockSummary {
  suppliers_to_contact: number;
  items_needing_restock: number;
  out_of_stock_count: number;
  critical_count: number;
  unassigned_count: number;
  suggested_units: number;
  estimated_cost: number;
  items_without_cost: number;
}

export interface RestockOverview {
  summary: RestockSummary;
  groups: RestockGroup[];
}

export interface SupplierPayablesSummary {
  pending_total: number;
  overdue_total: number;
  due_soon_total: number;
  active_count: number;
  overdue_count: number;
  next_due_on: string | null;
}

export interface SupplierPayables {
  matched_name: string;
  summary: SupplierPayablesSummary;
  debts: DebtOverview[];
  debts_truncated: boolean;
}

export interface RestockFilterDto {
  supplier_id?: number;
  include_unassigned?: boolean;
  only_urgent?: boolean;
  category_id?: number;
  search?: string;
  window_days?: number;
  cover_days?: number;
}

// ---- Faltantes (stock negativo) ----
export type ShortageTrend = 'growing' | 'steady' | 'stopped';

export interface ShortageItem {
  variant_id: number;
  product_name: string;
  brand: string | null;
  attributes: unknown;
  sku: string | null;
  barcode: string | null;
  category_name: string;
  stock: number;
  owed: number;
  negative_since: string | null;
  sold_7d: number;
  sold_prev_7d: number;
  sold_window: number;
  trend: ShortageTrend;
  on_order: number;
  order_list_ids: number[];
  recommended: number;
  unit_cost: number | null;
  supplier_id: number | null;
  supplier_name: string | null;
}

export interface ShortageSummary {
  products: number;
  owed_units: number;
  growing: number;
  on_order_units: number;
  to_order_units: number;
  estimated_cost: number;
  items_without_cost: number;
}

export interface ShortageOverview {
  summary: ShortageSummary;
  items: ShortageItem[];
}

export interface RegisterShortageOrderDto {
  title?: string;
  notes?: string;
  items: { variant_id: number; quantity: number }[];
  created_by?: string;
}

export interface RegisteredOrder {
  list_id: number;
  items: number;
}

// ── Importación de proveedores (U-03) ─────────────────────────────────────────

export type ImportSupplierStatus = 'new' | 'existing' | 'inactive' | 'invalid';
export type ImportLinkStatus = 'none' | 'new' | 'existing' | 'duplicate' | 'invalid';

export interface SupplierImportRow {
  line: number;
  supplier: string;
  phone: string | null;
  product_code: string | null;
  product_name: string | null;
  supplier_status: ImportSupplierStatus;
  link_status: ImportLinkStatus;
  error: string | null;
}

export interface SupplierImportPreview {
  rows: SupplierImportRow[];
  new_suppliers: number;
  existing_suppliers: number;
  new_links: number;
  existing_links: number;
  error_rows: number;
  can_apply: boolean;
}

export interface SupplierImportResult {
  applied: boolean;
  suppliers_created: number;
  suppliers_skipped: number;
  links_created: number;
  links_skipped: number;
  preview: SupplierImportPreview;
}

export interface SupplierImportDto {
  text: string;
  updated_by?: string | null;
}
