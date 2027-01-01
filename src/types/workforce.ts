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
  /** Aditivos y opcionales (TIENDA-01): un PC anterior los ignora. Solo aparecen si se capturaron. */
  contact_name?: string;
  neighborhood?: string;
  business_type?: string;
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
  /** Línea fraccionaria: `0` (centinela: un PC viejo rechaza solo esa venta) y la cantidad va en `quantity_milli`. */
  quantity: number;
  /** Solo líneas fraccionarias: milésimas enteras (1..100 000 000), no múltiplo de 1000. Las enteras no lo llevan. */
  quantity_milli?: number;
  unit_price: number;
  discount: number;
  tax: number;
  subtotal: number;
}

export interface WorkdaySalePayment {
  method: PaymentMethod;
  amount: number;
  /**
   * `false` = el vendedor no eligió el método (cobro simplificado «Pagado»). Aditivo y opcional;
   * ausente = método elegido por quien vendió, como siempre.
   */
  declared?: boolean;
}

export type SaleEditReason = 'error' | 'discount' | 'payment' | 'other';

/** La venta tal como estaba antes de una edición (revisión anterior). Importes en centésimas. */
export interface SaleStateSnapshot {
  total: number;
  discount: number;
  notes: string | null;
  /** Parte pagada ahora. */
  paid: number;
  /** Parte fiada. */
  credit: number;
  items: { barcode: string; name: string; quantity: number; quantity_milli?: number; unit_price: number; discount: number }[];
}

/** Bloque `edit` de una venta editada antes de enviarse (camino 1). */
export interface SaleEditBlock {
  id: string;
  revision: number;
  edited_at: string;
  reason: SaleEditReason;
  note?: string | null;
  previous: SaleStateSnapshot;
}

/** Fiado de una venta en el archivo de la jornada (`creditSales[]`). */
export interface CreditSaleExport {
  id: string;
  saleId: string;
  storeId: string;
  storeName: string;
  date: string;
  dueDate?: string;
  amount: number;
  note?: string;
  /** Se cobra al entregar: el PC lo pone «por cobrar» en la entrega. */
  onDelivery?: boolean;
}

/** Abono a un fiado en el archivo de la jornada (`creditPayments[]`; contrato: CONTRATO-DEVOLUCIONES-FIADO §1). */
export interface CreditPaymentExport {
  id: string;
  creditId: string;
  amount: number;
  method: 'cash' | 'transfer' | 'card';
  /** RFC 3339. */
  paidAt: string;
  note?: string;
}

/** Edición de una venta ya enviada (`saleEdits[]`, camino 2). */
export interface SaleEditExport {
  id: string;
  localId: number;
  baseRevision: number;
  revision: number;
  editedAt: string;
  reason: SaleEditReason;
  note?: string;
  /** La venta como el PC la conoce, para comprobar que es la misma. */
  saleCreatedAt?: string;
  saleTotal?: number;
  previous: SaleStateSnapshot;
  sale: {
    observations: string | null;
    subtotal: number;
    discount: number;
    tax: number;
    total: number;
    items: WorkdaySaleItem[];
    payments: WorkdaySalePayment[];
  };
  credit: { id: string; amount: number; dueDate?: string; note?: string } | null;
}

/** Lo que decidió el PC sobre una edición (`agenda.json.saleEditDecisions[]`). */
export interface SaleEditDecision {
  editId: string;
  saleLocalId: number;
  revision: number;
  status: 'applied' | 'en_revision' | 'rejected' | 'orphan' | 'superseded';
  note?: string;
  at: string;
}

/** Una edición guardada en el celular (tabla `sale_edits`). */
export interface SaleEditRecord {
  id: string;
  saleId: number;
  workerId: string;
  revision: number;
  editedAt: string;
  reason: SaleEditReason;
  note?: string;
  previous: SaleStateSnapshot;
  /** Venta completa nueva y fiado, ya con la forma del archivo. */
  current: { sale: SaleEditExport['sale']; credit: SaleEditExport['credit'] };
  /** `variant_id` → diferencia de unidades. */
  stockDelta: Record<string, number>;
  /** Fecha y total originales de la venta, para la comprobación del PC. */
  saleCreatedAt?: string;
  saleTotal?: number;
  sentExportId: string | null;
  decision?: SaleEditDecision['status'];
  decisionNote?: string;
  decidedAt?: string;
}

export interface WorkdaySale {
  id: string;
  /** Número local de la venta en el celular: identidad estable para devoluciones y ediciones. Opcional. */
  local_id?: number;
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
  /** Venta editada antes de enviarse: cómo era la primera vez. Opcional. */
  edit?: SaleEditBlock;
}

export interface WorkdayCash {
  opening_amount: number;
  closing_expected: number;
  closing_counted: number;
  notes: string | null;
}

export type ReturnReason = 'damaged' | 'expired' | 'order_error' | 'store_closed' | 'other' | 'regret';
/** Devolución o arrepentimiento. Ausente = 'return'. */
export type ReturnKind = 'return' | 'regret';
export type ReturnValidationStatus = 'accepted' | 'rejected' | 'adjusted';
export type ReturnSaleLink = 'none' | 'pending' | 'linked' | 'mismatch';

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
  items: { productId?: string; name: string; quantity: number; quantity_milli?: number }[];
  /** Aditivos y opcionales (atribución a una venta); ausentes = «Sin venta registrada». */
  kind?: ReturnKind;
  saleLocalId?: number;
  saleInvoice?: string;
  saleCreatedAt?: string;
  saleTotal?: number;
}

export interface WorkdayExport {
  schema_version: 1;
  /** `base_id` del último inventario aplicado en el celular; ausente si no se conoce. */
  base_id?: string;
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
  /** Fiados de las ventas de la jornada. Aditivo y opcional; dentro de lo firmado. */
  creditSales?: CreditSaleExport[];
  /** Abonos a fiados (de esta u otra jornada). Aditivo y opcional; dentro de lo firmado. */
  creditPayments?: CreditPaymentExport[];
  /** Ediciones de ventas ya enviadas. Aditivo y opcional; dentro de lo firmado. */
  saleEdits?: SaleEditExport[];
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
  /** Variante «Caja» (admite fracciones): solo el entero 1; ausente = no fraccionable. Una presentación nunca lo lleva. */
  fractional?: 1;
  /** Stock exacto en milésimas (solo con `fractional`); `stock` sigue siendo su parte entera hacia abajo. */
  stock_milli?: number;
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
