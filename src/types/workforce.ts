import type { PaymentMethod } from './index';

export interface GeoPoint {
  latitude: number;
  longitude: number;
  accuracy_meters?: number;
  captured_at?: string;
}

export type VisitOutcome = 'invoiced' | 'closed' | 'no_sale' | 'not_found' | 'rescheduled';
export type NoSaleReason = 'closed' | 'has_stock' | 'price' | 'owner_absent' | 'other';
export type CheckinMethod = 'gps' | 'manual';
export type BreakKind = 'lunch' | 'rest' | 'other';

export interface WorkdayBreak {
  kind: BreakKind;
  started_at: string;
  ended_at: string;
}

export interface PlannedStop {
  sequence: number;
  customer_key: string;
  customer_name: string;
  location?: GeoPoint;
}

export interface WorkdayRoute {
  id: string;
  name: string;
  stops: PlannedStop[];
}

export interface WorkdayCustomer {
  key: string;
  registered_at: string;
  name: string;
  document_type: string | null;
  document_number: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  city?: string | null;
  location: GeoPoint | null;
  created_by_worker_id: string;
}

export interface WorkdayVisit {
  id: string;
  sequence: number;
  planned_stop: number | null;
  customer_key: string | null;
  customer_name: string | null;
  arrived_at: string;
  departed_at: string | null;
  checkin_method: CheckinMethod;
  location: GeoPoint | null;
  outcome: VisitOutcome;
  no_sale_reason: NoSaleReason | null;
  notes: string | null;
}

export interface WorkdaySaleItem {
  barcode: string;
  name: string;
  quantity: number;
  unit_price: number;
  discount: number;
  tax: number;
  subtotal: number;
}

export interface WorkdaySalePayment {
  method: PaymentMethod;
  amount: number;
}

export interface WorkdaySale {
  id: string;
  invoice: string;
  visit_id: string | null;
  customer_key: string | null;
  created_at: string;
  delivery_date?: string | null;
  observations?: string | null;
  status: 'completed' | 'cancelled' | 'refunded';
  subtotal: number;
  discount: number;
  tax: number;
  total: number;
  items: WorkdaySaleItem[];
  payments: WorkdaySalePayment[];
}

export interface WorkdayCash {
  opening_amount: number;
  closing_expected: number;
  closing_counted: number;
  notes: string | null;
}

export type ReturnReason = 'damaged' | 'expired' | 'order_error' | 'store_closed' | 'other';

/** Informe de devolución del vendedor (campo opcional `returnReports` de la jornada; no mueve inventario). */
export interface ReturnReportExport {
  id: string;
  createdAt: string;
  /** Día de Colombia (AAAA-MM-DD) al que corresponde la devolución. */
  reportDate: string;
  storeId?: string;
  storeName: string;
  reason: ReturnReason;
  note?: string;
  items: { productId?: string; name: string; quantity: number }[];
}

export interface WorkdayExport {
  schema_version: 1;
  export_id: string;
  exported_at: string;
  source: { application: string; device_id: string };
  worker: { id: string; name: string; phone?: string | null };
  route: WorkdayRoute | null;
  shift: {
    id: string;
    opened_at: string;
    closed_at: string;
    timezone: string;
    start_location: GeoPoint | null;
    end_location: GeoPoint | null;
    breaks: WorkdayBreak[];
  };
  cash: WorkdayCash | null;
  customers_registered: WorkdayCustomer[];
  visits: WorkdayVisit[];
  sales: WorkdaySale[];
  summary?: { visits_count: number; sales_count: number; sales_total: number };
  /** Inventario del PC con cuyos precios vendió el celular (`snapshot_id`). */
  catalog_snapshot_id?: string;
  /** Informes de devolución del vendedor. Aditivo y opcional: los PC anteriores lo ignoran. */
  returnReports?: ReturnReportExport[];
  /** Resultados de entrega del trabajador (rol entregador). Aditivo y opcional; dentro de lo firmado. */
  deliveryResults?: import('../utils/deliveryResults').DeliveryResultExport[];
}

export interface WorkerProfile {
  id: string;
  name: string;
  role: string;
}

export interface VisitStat {
  visitId: string;
  sequence: number;
  customerName: string;
  arrivedAt: string;
  departedAt: string | null;
  durationMs: number | null;
  travelBeforeMs: number | null;
  outcome: VisitOutcome;
  noSaleReason: NoSaleReason | null;
  timeToSaleMs: number | null;
  saleTotal: number;
  plannedStop: number | null;
}

export interface WorkdayStats {
  shiftId: string;
  workerId: string;
  workerName: string;
  date: string;
  shiftMs: number;
  breakMs: number;
  visits: number;
  byOutcome: Record<VisitOutcome, number>;
  invoicedVisits: number;
  conversion: number;
  noSaleReasons: Record<string, number>;
  incompleteVisits: number;
  inStoreMs: number;
  travelMs: number;
  otherMs: number;
  travelGapsMs: number[];
  avgTravelMs: number | null;
  maxTravelMs: number | null;
  avgVisitMs: number | null;
  firstVisitDelayMs: number | null;
  lastVisitToCloseMs: number | null;
  distanceKm: number;
  avgSpeedKmh: number | null;
  salesCount: number;
  salesTotal: number;
  avgTicket: number;
  salesPerFieldHour: number;
  byMethod: Record<PaymentMethod, number>;
  newCustomers: number;
  plan: {
    planned: number;
    visitedPlanned: number;
    outOfRoute: number;
    adherence: number | null;
    missedStops: PlannedStop[];
  };
  cashDifference: number | null;
  visitStats: VisitStat[];
}

export interface WorkerRow {
  workerId: string;
  name: string;
  workdays: number;
  visits: number;
  conversion: number;
  salesCount: number;
  salesTotal: number;
  avgTicket: number;
  avgTravelMs: number | null;
  avgVisitMs: number | null;
  planAdherence: number | null;
  cashDifference: number;
}

export interface ProductRow {
  barcode: string;
  name: string;
  quantity: number;
  revenue: number;
}

export interface ConsolidatedStats {
  workdays: number;
  workers: number;
  visits: number;
  invoicedVisits: number;
  conversion: number;
  salesCount: number;
  salesTotal: number;
  avgTicket: number;
  byMethod: Record<PaymentMethod, number>;
  newCustomers: number;
  noSaleReasons: Record<string, number>;
  byHour: { hour: number; sales: number; total: number }[];
  avgTravelMs: number | null;
  maxTravelMs: number | null;
  avgVisitMs: number | null;
  planAdherence: number | null;
  cashDifference: number;
  byWorker: WorkerRow[];
  topProducts: ProductRow[];
}

export interface CatalogEntry {
  barcode: string;
  name: string;
  stock: number;
  /** Presentación (caja, media caja…): código del producto base. Opcional; va con `units`. */
  base_barcode?: string;
  /** Unidades base que trae la presentación (entero 2–100000). */
  units?: number;
}

export interface StockImpactRow {
  barcode: string;
  name: string;
  quantity: number;
  before: number | null;
  after: number | null;
  known: boolean;
  negative: boolean;
}

export type ImportStatus = 'ready' | 'duplicate' | 'invalid';

export interface ImportPreviewItem {
  fileName: string;
  status: ImportStatus;
  reason: string | null;
  errors: string[];
  warnings: string[];
  workday: WorkdayExport | null;
  stats: WorkdayStats | null;
  newCustomers: number;
}

export interface ImportPreview {
  items: ImportPreviewItem[];
  accepted: WorkdayExport[];
  stockImpact: StockImpactRow[];
}
