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
  /** Ausente o `null` = el vendedor no eligió método (cobro «Pagado»): cuenta como efectivo no declarado. */
  method?: PaymentMethod | null;
  amount: number;
  /** `false` = método no declarado (se guarda como efectivo con `method_source = 'default'`). */
  declared?: boolean;
}

/** Fiado de una venta (`creditSales[]` de la jornada): la parte que el cliente quedó debiendo. */
export interface WorkdayCreditSale {
  id: string;
  saleId: string;
  storeId?: string | null;
  storeName: string;
  date: string;
  dueDate?: string | null;
  amount: number;
  note?: string | null;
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
  /** Número local de la venta en el celular (estable; enlaza devoluciones y ediciones). */
  local_id?: number | null;
}

export interface WorkdayCash {
  opening_amount: number;
  closing_expected: number;
  closing_counted: number;
  notes: string | null;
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
  /** Fiados de las ventas de la jornada (campo opcional; el PC los importa en Fiados). */
  creditSales?: WorkdayCreditSale[];
  /** Abonos a fiado cobrados en la jornada. */
  creditPayments?: { id: string; amount: number; method: 'cash' | 'transfer' }[];
  summary?: { visits_count: number; sales_count: number; sales_total: number };
}

export interface WorkerProfile {
  id: string;
  name: string;
  role: string;
  /** `YYYY-MM-DD` en que entró al equipo; solo lo trae el PC. */
  since?: string | null;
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
  /** Parte de lo vendido que quedó fiada. Cobrado = salesTotal − creditTotal. */
  creditTotal: number;
  avgTicket: number;
  salesPerFieldHour: number;
  /** Efectivo/tarjeta/transferencia con método elegido. NO incluye `undeclared`. */
  byMethod: Record<PaymentMethod, number>;
  /** Cobrado sin método declarado («Pagado» del celular): no entra a «efectivo esperado». */
  undeclared: number;
  newCustomers: number;
  plan: {
    planned: number;
    visitedPlanned: number;
    outOfRoute: number;
    adherence: number | null;
    missedStops: PlannedStop[];
  };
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
  creditTotal: number;
  avgTicket: number;
  avgTravelMs: number | null;
  avgVisitMs: number | null;
  planAdherence: number | null;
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
  creditTotal: number;
  avgTicket: number;
  byMethod: Record<PaymentMethod, number>;
  /** Cobrado sin método declarado («Pagado (sin método)»), aparte del efectivo. */
  undeclared: number;
  newCustomers: number;
  noSaleReasons: Record<string, number>;
  byHour: { hour: number; sales: number; total: number }[];
  avgTravelMs: number | null;
  maxTravelMs: number | null;
  avgVisitMs: number | null;
  planAdherence: number | null;
  byWorker: WorkerRow[];
  topProducts: ProductRow[];
}

export interface CatalogEntry {
  barcode: string;
  name: string;
  stock: number;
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
