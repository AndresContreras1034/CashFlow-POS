// ============================================================
// CATEGORÍAS
// ============================================================

export interface Category {
  id: number;
  name: string;
  description?: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface CreateCategoryDto {
  name: string;
  description?: string;
}

export interface UpdateCategoryDto {
  name?: string;
  description?: string;
  is_active?: boolean;
}

// ============================================================
// PRODUCTOS
// ============================================================

export interface Product {
  id: number;
  category_id: number;
  name: string;
  description?: string;
  brand?: string;
  image_url?: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface ProductWithCategory extends Product {
  category_name: string;
}

export interface CreateProductDto {
  category_id: number;
  name: string;
  description?: string;
  brand?: string;
  image_url?: string;
}

export interface UpdateProductDto {
  category_id?: number;
  name?: string;
  description?: string;
  brand?: string;
  image_url?: string;
  is_active?: boolean;
}

// ============================================================
// VARIANTES
// ============================================================

export type StockStatus = 'ok' | 'low' | 'out_of_stock';

export interface ProductVariant {
  id: number;
  product_id: number;
  attributes: Record<string, string>;
  sku?: string;
  barcode?: string;
  price: number; // centavos
  cost: number;  // centavos
  stock: number;
  stock_min: number;
  allow_negative: boolean;
  /** Casilla «Caja»: la variante admite fracciones. Ausente = false (API anterior). */
  fractional?: boolean;
  /** Existencias exactas en milésimas (1 unidad = 1000). Ausente = `stock` × 1000. */
  stock_milli?: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface VariantWithProduct extends ProductVariant {
  product_name: string;
  brand?: string;
  image_url?: string;
  category_id: number;
  category_name: string;
}

export interface CreateVariantDto {
  product_id: number;
  attributes: Record<string, string>;
  sku?: string;
  barcode?: string;
  price: number;
  cost?: number;
  stock?: number;
  stock_min?: number;
  allow_negative?: boolean;
  /** Casilla «Caja». */
  fractional?: boolean;
  /** Stock inicial exacto en milésimas; si viene, manda sobre `stock`. */
  stock_milli?: number;
}

export interface UpdateVariantDto {
  attributes?: Record<string, string>;
  sku?: string;
  barcode?: string;
  price?: number;
  cost?: number;
  stock_min?: number;
  allow_negative?: boolean;
  is_active?: boolean;
  /** Casilla «Caja» (apagarla se rechaza si ya hubo fracciones). */
  fractional?: boolean;
}

// ============================================================
// MOVIMIENTOS DE INVENTARIO (KARDEX)
// ============================================================

export type MovementType =
  | 'purchase'
  | 'sale'
  | 'sale_return'
  | 'manual_in'
  | 'manual_out'
  | 'adjustment'
  | 'initial_stock';

export type MovementReason =
  | 'damaged'
  | 'lost'
  | 'expired'
  | 'theft'
  | 'internal_use'
  | 'count_correction'
  | 'other';

export interface InventoryMovement {
  id: number;
  variant_id: number;
  movement_type: MovementType;
  quantity: number;
  stock_before: number;
  stock_after: number;
  /** Exactos, en milésimas (1 unidad = 1000). */
  quantity_milli?: number;
  stock_before_milli?: number;
  stock_after_milli?: number;
  unit_cost: number;
  sale_id?: number;
  purchase_id?: number;
  reason: MovementReason | null;
  notes?: string;
  created_by: string;
  created_at: string;
}

export interface MovementWithDetails extends InventoryMovement {
  product_name: string;
  attributes: Record<string, string>;
  sku?: string;
  barcode?: string;
}

// ============================================================
// DTOs DE STOCK
// ============================================================

export interface StockEntryDto {
  variant_id: number;
  quantity: number;
  unit_cost?: number;
  notes?: string;
  created_by?: string;
  /** Una clave por operación del usuario; evita aplicarla dos veces. */
  idempotency_key?: string;
}

export interface StockOutDto {
  variant_id: number;
  quantity: number;
  unit_cost?: number | null;
  reason?: MovementReason;
  notes?: string;
  created_by?: string;
  /** Una clave por operación del usuario; evita aplicarla dos veces. */
  idempotency_key?: string;
}

export interface StockAdjustmentDto {
  variant_id: number;
  actual_stock: number;
  /** Stock real exacto en milésimas; si viene, manda sobre `actual_stock`. */
  actual_stock_milli?: number;
  reason?: MovementReason;
  notes?: string;
  created_by?: string;
}

// ============================================================
// FILTROS
// ============================================================

export interface ProductFilterDto {
  category_id?: number;
  without_supplier?: boolean;
  search?: string;
  is_active?: boolean;
  variant_is_active?: boolean;
  stock_status?: 'ok' | 'low' | 'out_of_stock';
  sort_by?: 'name' | 'brand' | 'category' | 'created_at';
  sort_dir?: 'asc' | 'desc';
  page?: number;
  page_size?: number;
}

export interface KardexFilterDto {
  variant_id?: number;
  product_id?: number;
  movement_type?: string;
  date_from?: string;
  date_to?: string;
  page?: number;
  page_size?: number;
}

// ============================================================
// RESPUESTAS
// ============================================================

export interface PaginatedResponse<T> {
  data: T[];
  total: number;
  page: number;
  page_size: number;
  total_pages: number;
}

export interface LowStockItemDto {
  variant_id: number;
  product_name: string;
  attributes: Record<string, string>;
  barcode?: string;
  stock: number;
  stock_milli?: number;
  stock_min: number;
  stock_status: string;
}

export interface InventoryValueDto {
  value_at_cost: number;
  potential_sale_value: number;
  variants_without_cost: number;
  negative_stock_variants: number;
  variants_valued: number;
}

export interface ProductStockStatsDto {
  product_id: number;
  variant_count: number;
  total_stock: number;
  min_stock_min: number;
  min_price: number;
  max_price: number;
  low_variants: number;
  out_variants: number;
  without_supplier: number;
}

export interface ExportSummaryDto {
  active_rows: number;
  inactive_rows: number;
  low_stock_rows: number;
}

export type LicenseKind = 'purchase' | 'rental';
export type LicenseStatusKind = 'unlicensed' | 'active' | 'expired' | 'invalid';

export interface LicenseStatusDto {
  installation_id: string;
  status: LicenseStatusKind;
  license_id: string | null;
  licensee: string | null;
  kind: LicenseKind | null;
  expires_at: string | null;
  source_code_access: boolean;
  message: string;
}

// ============================================================
// AJUSTES
// ============================================================

export interface AppSettings {
  id: number;
  business_name: string;
  tax_id: string | null;
  address: string | null;
  phone: string | null;
  email: string | null;
  currency: string;
  currency_decimals: number;
  tax_rate_bps: number;
  tax_name: string;
  timezone: string;
  ticket_header: string | null;
  ticket_footer: string | null;
  show_logo: boolean;
  show_tax_id: boolean;
  show_address: boolean;
  show_phone: boolean;
  show_cashier: boolean;
  show_tax_breakdown: boolean;
  show_discounts: boolean;
  show_payment_method: boolean;
  low_stock_default_threshold: number;
  logo_url: string | null;
  printer_name: string | null;
  created_at: string;
  updated_at: string;
}

export interface UpdateSettingsDto {
  business_name?: string;
  // Nullable fields always replace current values; null clears the field.
  tax_id: string | null;
  address: string | null;
  phone: string | null;
  email: string | null;
  currency?: string;
  currency_decimals?: number;
  tax_rate_bps?: number;
  tax_name?: string;
  timezone?: string;
  ticket_header: string | null;
  ticket_footer: string | null;
  show_logo?: boolean;
  show_tax_id?: boolean;
  show_address?: boolean;
  show_phone?: boolean;
  show_cashier?: boolean;
  show_tax_breakdown?: boolean;
  show_discounts?: boolean;
  show_payment_method?: boolean;
  low_stock_default_threshold?: number;
  logo_url: string | null;
  // "" quita la impresora; si se omite, no cambia.
  printer_name?: string;
}
// ============================================================
// VENTAS
// ============================================================

export type PaymentMethod = 'cash' | 'card' | 'transfer';
export type SaleStatus = 'completed' | 'cancelled' | 'refunded';

export interface Sale {
  id: number;
  customer_id: number | null;
  subtotal: number;
  tax: number;
  discount: number;
  total: number;
  status: SaleStatus;
  notes: string | null;
  courtesy_reason: string | null;
  cash_received: number | null;
  change_given: number | null;
  created_by: string;
  created_at: string;
  voided_at: string | null;
  void_reason: string | null;
  voided_by: string | null;
}

export interface SaleItem {
  id: number;
  sale_id: number;
  variant_id: number;
  quantity: number;
  unit_price: number;
  unit_cost: number | null;
  discount: number;
  tax: number;
  subtotal: number;
}

export interface SalePayment {
  id: number;
  sale_id: number;
  method: PaymentMethod;
  amount: number;
}

export interface SaleDetail extends Sale {
  items: SaleItem[];
  payments: SalePayment[];
  item_names: SaleItemName[];
  /** Fiado activo de la venta (centésimas). 0/ausente = sin fiado. */
  credit_total?: number;
  /** Ids de `payments` cobrados sin método declarado: se rotulan «Pagado (sin método)». */
  undeclared_payment_ids?: number[];
}

export interface SaleItemName {
  item_id: number;
  product_name: string;
  sku: string | null;
  attributes: Record<string, unknown>;
}

export interface CreateSaleItemDto {
  variant_id: number;
  quantity: number;
  discount?: number | null;
}

export interface CreateSalePaymentDto {
  method: PaymentMethod;
  amount: number;
}

export interface CreateSaleDto {
  customer_id?: number | null;
  items: CreateSaleItemDto[];
  payments: CreateSalePaymentDto[];
  discount?: number | null;
  cash_received?: number | null;
  notes?: string | null;
  courtesy_reason?: string | null;
  created_by?: string | null;
  idempotency_key?: string | null;
}

export interface VoidSaleDto {
  target_status: 'cancelled' | 'refunded';
  reason: string;
  performed_by?: string | null;
}

export interface AssignSaleCustomerDto {
  customer_id: number | null;
  performed_by?: string | null;
}

export interface SaleFilterDto {
  status?: string | null;
  customer_id?: number | null;
  date_from?: string | null;
  date_to?: string | null;
  sale_id?: number | null;
  payment_method?: string | null;
  /** `edited` | `returns` | `regret`: solo ventas con esa etiqueta. Vacío = todas. */
  mark?: SaleMarkFilter | null;
  page?: number;
  page_size?: number;
}

export type SaleMarkFilter = 'edited' | 'returns' | 'regret';

/** Lo que el historial rotula de una venta. */
export interface SaleMarks {
  sale_id: number;
  /** Revisión aplicada (0 = nunca editada). */
  revision: number;
  /** Ediciones del celular esperando decisión (en revisión o huérfanas). */
  edits_pending: number;
  return_reports: number;
  regret_reports: number;
  /** Devoluciones de dinero confirmadas. */
  money_returns: number;
}

export interface SaleListResponse extends PaginatedResponse<Sale> {
  total_amount: number;
  marks?: SaleMarks[];
}
export interface ImportRowResult {
  row_number: number;
  product_name: string;
  sku?: string;
  price?: number | null;
  stock_milli?: number | null;
  status: 'new_product' | 'existing_product' | 'skipped_duplicate_sku' | 'error';
  message?: string;
}

export interface ImportSummaryDto {
  new_categories: number;
  new_products: number;
  new_variants: number;
  skipped: number;
  errors: number;
  supplier_links: number;
  new_suppliers: string[];
  rows: ImportRowResult[];
  total_rows: number;
  rows_truncated: boolean;
  can_execute: boolean;
}

export type StocktakeStatus = 'counting' | 'applied' | 'cancelled';

export interface Stocktake {
  id: number;
  category_id: number | null;
  category_name: string | null;
  status: StocktakeStatus;
  notes: string | null;
  created_by: string;
  created_at: string;
  applied_at: string | null;
  cancelled_at: string | null;
  total_lines: number;
  counted_lines: number;
}

export interface CreateStocktakeDto {
  category_id?: number | null;
  notes?: string | null;
  created_by?: string | null;
}

export interface StocktakeLineFilterDto {
  search?: string | null;
  only_pending?: boolean;
  page?: number;
  page_size?: number;
}

/** Fila para el conteo ciego: no contiene el stock del sistema. */
export interface StocktakeCountLineDto {
  variant_id: number;
  product_name: string;
  attributes: Record<string, string>;
  sku: string | null;
  barcode: string | null;
  counted_stock: number | null;
  /** Conteo exacto en milésimas (1 unidad = 1000). */
  counted_stock_milli?: number | null;
  /** Variante «Caja»: admite hasta 3 decimales. */
  fractional?: boolean;
}

export interface StocktakeReviewLineDto {
  variant_id: number;
  product_name: string;
  attributes: Record<string, string>;
  sku: string | null;
  barcode: string | null;
  expected_stock: number;
  current_stock: number;
  counted_stock: number;
  difference: number;
  moved_during_count: boolean;
  difference_milli?: number;
  expected_stock_milli?: number;
  counted_stock_milli?: number;
  fractional?: boolean;
}

export interface StocktakeSummaryDto {
  uncounted: number;
  matching: number;
  with_difference: number;
  surplus_units: number;
  shortage_units: number;
  moved_during_count: number;
}

// ============================================================
// AUDITORÍA
// ============================================================

export type AuditCategory = 'business' | 'error';
export type AuditOutcome = 'success' | 'failure';
export type AuditModule =
  | 'sales'
  | 'inventory'
  | 'cash'
  | 'stocktake'
  | 'settings'
  | 'import'
  | 'licensing'
  | 'billing'
  | 'system'
  | 'debts'
  | 'customers'
  | 'suppliers'
  | 'backup'
  | 'auth';

/** Un campo que cambió: solo aparecen los campos modificados. */
export interface AuditChange {
  from: unknown;
  to: unknown;
}

export interface AuditEvent {
  id: number;
  /** ISO-8601 UTC */
  created_at: string;
  correlation_id: string | null;
  category: AuditCategory;
  module: AuditModule;
  action: string;
  outcome: AuditOutcome;
  actor: string | null;
  entity_type: string | null;
  entity_id: string | null;
  summary: string;
  changes: Record<string, AuditChange> | null;
  metadata: Record<string, unknown> | null;
  error_message: string | null;
}

export interface AuditFilterDto {
  module?: AuditModule;
  category?: AuditCategory;
  outcome?: AuditOutcome;
  action?: string;
  entity_type?: string;
  entity_id?: string;
  correlation_id?: string;
  search?: string;
  /** 'YYYY-MM-DD', inclusivo */
  date_from?: string;
  /** 'YYYY-MM-DD', inclusivo */
  date_to?: string;
  sort_dir?: 'asc' | 'desc';
  page?: number;
  page_size?: number;
}

export interface StocktakeReviewDto {
  stocktake: Stocktake;
  summary: StocktakeSummaryDto;
  lines: StocktakeReviewLineDto[];
}

export interface StocktakeApplyResultDto {
  adjusted: number;
  unchanged: number;
  uncounted: number;
}

export * from './reports';
export * from './customers';
export * from './suppliers';
