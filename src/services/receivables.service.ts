import { invoke } from '@tauri-apps/api/core';

export type Risk = 'red' | 'amber' | 'green';

export interface AgingBucket {
  label: string;
  amount: number;
  count: number;
}

export interface StoreReceivable {
  customer_id: number | null;
  store_name: string;
  unlinked: boolean;
  worker_name: string | null;
  debt: number;
  buckets: [number, number, number, number];
  overdue: number;
  fiados: number;
  max_days: number;
  over_30_bps: number;
  paid_ratio_bps: number | null;
  sales_12m: number;
  months_owed_x100: number | null;
  risk: Risk;
  reason: string;
}

export interface ReceivablesAging {
  today: string;
  total_debt: number;
  total_fiados: number;
  buckets: AgingBucket[];
  overdue_amount: number;
  overdue_count: number;
  red_stores: number;
  stores: StoreReceivable[];
  truncated: boolean;
}

export const getReceivablesAging = (
  filter: { workerId?: string; onlyOverdue?: boolean; minAmount?: number } = {},
): Promise<ReceivablesAging> =>
  invoke('get_receivables_aging', {
    workerId: filter.workerId ?? null,
    onlyOverdue: filter.onlyOverdue ?? false,
    minAmount: filter.minAmount ?? 0,
  });

export interface DormantBucket {
  label: string;
  value: number;
  count: number;
}

export interface DormantProduct {
  variant_id: number;
  product_name: string;
  attributes: Record<string, string>;
  category_name: string;
  stock_milli: number;
  cost: number;
  value: number;
  cost_missing: boolean;
  last_sale: string | null;
  last_entry: string | null;
  days_idle: number;
}

export interface DormantCapital {
  today: string;
  inventory_value: number;
  dormant_value: number;
  dormant_from: number;
  dormant_share_bps: number | null;
  buckets: DormantBucket[];
  products: DormantProduct[];
  truncated: boolean;
}

export const getDormantCapital = (
  filter: { categoryId?: number | null; minValue?: number; dormantFrom?: number } = {},
): Promise<DormantCapital> =>
  invoke('get_dormant_capital', {
    categoryId: filter.categoryId ?? null,
    minValue: filter.minValue ?? 0,
    dormantFrom: filter.dormantFrom ?? null,
  });

export interface SellerRow {
  worker_id: string;
  worker_name: string;
  sales: number;
  tickets: number;
  average_ticket: number;
  returns: number;
  net_sales: number;
  return_rate_bps: number | null;
  credit: number;
  credit_bps: number | null;
  discounts: number;
  discount_bps: number | null;
  visits: number;
  visits_invoiced: number;
  effectiveness_bps: number | null;
  cash_difference: number;
  cash_shifts: number;
  days_with_sales: number;
  sales_by_weekday: number[];
}

export interface SellerPerformance {
  date_from: string;
  date_to: string;
  sellers: SellerRow[];
}

export const getSellerPerformance = (dateFrom: string, dateTo: string, workerId?: string): Promise<SellerPerformance> =>
  invoke('get_seller_performance', { dateFrom, dateTo, workerId: workerId ?? null });

export type Urgency = 'red' | 'amber' | 'green';

export interface ReorderLine {
  variant_id: number;
  product_name: string;
  attributes: Record<string, string> | null;
  category_name: string;
  stock_milli: number;
  stock_min: number;
  incoming_milli: number;
  sold_milli: number;
  daily_milli: number;
  coverage_days_x10: number;
  lead_days: number;
  suggested_qty: number;
  cost: number;
  estimated_cost: number;
  cost_missing: boolean;
  urgency: Urgency;
  trend_changed: boolean;
  recent_daily_milli: number;
}

export interface SupplierOrder {
  supplier_id: number | null;
  supplier_name: string;
  lead_days: number;
  lines: ReorderLine[];
  estimated_cost: number;
  urgent: number;
}

export interface ReorderReport {
  today: string;
  window_days: number;
  target_days: number;
  products: number;
  estimated_cost: number;
  stockout_before_arrival: number;
  negative_stock: number;
  suppliers: SupplierOrder[];
  truncated: boolean;
}

export const getReorderReport = (
  filter: { windowDays?: number; targetDays?: number; supplierId?: number | null; categoryId?: number | null } = {},
): Promise<ReorderReport> =>
  invoke('get_reorder_report', {
    windowDays: filter.windowDays ?? 28,
    targetDays: filter.targetDays ?? 14,
    supplierId: filter.supplierId ?? null,
    categoryId: filter.categoryId ?? null,
  });

export interface MixTotals {
  sales: number;
  tickets: number;
  cash: number;
  card: number;
  transfer: number;
  credit: number;
}

export interface PaymentMix {
  date_from: string;
  date_to: string;
  totals: MixTotals;
  overpaid: number;
  credit_bps: number | null;
  credit_change_bps: number | null;
  collected: number;
  collection_bps: number | null;
  months: Array<{ month: string; totals: MixTotals; credit_bps: number | null }>;
}

export const getPaymentMix = (dateFrom: string, dateTo: string, workerId?: string): Promise<PaymentMix> =>
  invoke('get_payment_mix', { dateFrom, dateTo, workerId: workerId ?? null });

export interface ReturnsReport {
  date_from: string;
  date_to: string;
  total_value: number;
  total_tax: number;
  total_units: number;
  waste_value: number;
  lost_cost: number;
  waste_units_without_cost: number;
  by_product: Array<{ variant_id: number; product_name: string; attributes: Record<string, string> | null; units: number; value: number; waste_units: number; sold_milli: number; rate_bps: number | null }>;
  by_reason: Array<{ reason_code: string; units: number; value: number }>;
  by_seller: Array<{ worker_id: string; worker_name: string; value: number; sales: number; rate_bps: number | null }>;
}

export const getReturnsReport = (dateFrom: string, dateTo: string, workerId?: string): Promise<ReturnsReport> =>
  invoke('get_returns_report', { dateFrom, dateTo, workerId: workerId ?? null });

export interface DiscountsReport {
  date_from: string;
  date_to: string;
  total_discount: number;
  total_subtotal: number;
  discount_bps: number | null;
  courtesy_count: number;
  courtesy_value: number;
  courtesy_cost: number;
  rows: Array<{
    worker_id: string; worker_name: string; tickets: number; subtotal: number; discount: number; discount_bps: number | null;
    courtesy_count: number; courtesy_value: number; high: boolean;
  }>;
}

export const getDiscountsReport = (dateFrom: string, dateTo: string): Promise<DiscountsReport> =>
  invoke('get_discounts_report', { dateFrom, dateTo });

export type AbcClass = 'A' | 'B' | 'C' | 'None';

export interface ProfitRow {
  variant_id: number;
  product_name: string;
  attributes: Record<string, string> | null;
  category_name: string;
  units_milli: number;
  revenue: number;
  profit: number;
  costed_revenue: number;
  uncosted_units_milli: number;
  margin_bps: number | null;
  profit_per_unit: number | null;
  share_bps: number;
  class: AbcClass;
  avg_sold_cost: number | null;
  cost_now: number;
  cost_drift: number | null;
  cost_drift_bps: number | null;
  sells_much_earns_little: boolean;
}

export interface ProfitabilityReport {
  date_from: string;
  date_to: string;
  total_revenue: number;
  total_profit: number;
  uncosted_units_milli: number;
  class_a: number;
  class_b: number;
  class_c: number;
  rows: ProfitRow[];
  review_price: number[];
  truncated: boolean;
}

export const getProfitability = (dateFrom: string, dateTo: string, categoryId?: number | null): Promise<ProfitabilityReport> =>
  invoke('get_profitability', { dateFrom, dateTo, categoryId: categoryId ?? null });

export interface WeekMetrics {
  sales: number;
  tickets: number;
  profit: number;
  credit: number;
}

export interface WeeklyComparison {
  today: string;
  weeks: Array<{ week_start: string; days: number; current: WeekMetrics; year_ago: WeekMetrics }>;
  days: Array<{ weekday: number; date: string; this_week: WeekMetrics | null; last_week: WeekMetrics; year_ago: WeekMetrics }>;
  vs_last_week_bps: number | null;
  vs_year_ago_bps: number | null;
  previous_week: WeekMetrics;
  previous_year: WeekMetrics;
}

export const getWeeklyComparison = (): Promise<WeeklyComparison> => invoke('get_weekly_comparison');
