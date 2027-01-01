import { similarWorkerId } from './workerSetup';
import type { PaymentMethod } from '../types';
import { OTHER_DATABASE_REASON } from './baseIdentity';
import type {
  CatalogEntry,
  ConsolidatedStats,
  ImportPreview,
  ImportPreviewItem,
  ProductRow,
  StockImpactRow,
  VisitOutcome,
  VisitStat,
  WorkdayBreak,
  WorkdayExport,
  WorkdayStats,
  WorkerRow,
} from '../types/workforce';

const HOUR_MS = 3_600_000;
const CLOCK_TOLERANCE_MS = 10 * 60_000;
const OUTCOMES: VisitOutcome[] = ['invoiced', 'closed', 'no_sale', 'not_found', 'rescheduled'];
const METHODS: PaymentMethod[] = ['cash', 'card', 'transfer'];
const SALE_STATUSES = ['completed', 'cancelled', 'refunded'] as const;
const DOCUMENT_KEY = /^[A-Z]{2,5}:\S+$/;

const ms = (iso: string): number => Date.parse(iso);
const sum = (values: number[]): number => values.reduce((total, value) => total + value, 0);
const average = (values: number[]): number | null =>
  values.length > 0 ? Math.round(sum(values) / values.length) : null;

export const formatDuration = (value: number | null): string => {
  if (value === null) return '—';
  const minutes = Math.round(value / 60_000);
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return hours > 0 ? `${hours} h ${String(rest).padStart(2, '0')} min` : `${rest} min`;
};

/** Hora de pared escrita en el JSON, conservando su zona horaria. */
export const clockTime = (iso: string): string => iso.slice(11, 16);
export const formatPercent = (ratio: number | null): string =>
  ratio === null ? '—' : `${Math.round(ratio * 100)}%`;

export interface LatLng { latitude: number; longitude: number }

/** Distancia en línea recta entre dos puntos, en km. */
export function haversineKm(a: LatLng, b: LatLng): number {
  const rad = (degrees: number) => (degrees * Math.PI) / 180;
  const h =
    Math.sin(rad(b.latitude - a.latitude) / 2) ** 2 +
    Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) *
      Math.sin(rad(b.longitude - a.longitude) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

/** Milisegundos del tramo que coinciden con descansos declarados. */
export const breakOverlap = (from: number, to: number, breaks: WorkdayBreak[]): number =>
  sum(breaks.map(item =>
    Math.max(0, Math.min(to, ms(item.ended_at)) - Math.max(from, ms(item.started_at))),
  ));

interface TimedVisit { arrived_at: string; departed_at: string | null }

/** Omite los tramos sin hora de salida, en vez de estimarlos. */
export function travelGaps(visits: TimedVisit[], breaks: WorkdayBreak[]): number[] {
  const sorted = [...visits].sort((a, b) => ms(a.arrived_at) - ms(b.arrived_at));
  const gaps: number[] = [];
  for (let i = 0; i < sorted.length - 1; i++) {
    const left = sorted[i].departed_at;
    if (!left) continue;
    const from = ms(left);
    const to = ms(sorted[i + 1].arrived_at);
    gaps.push(Math.max(0, to - from - breakOverlap(from, to, breaks)));
  }
  return gaps;
}

export interface WorkdayValidation {
  errors: string[];
  warnings: string[];
  workday: WorkdayExport | null;
}

type JsonRecord = Record<string, unknown>;
const isObject = (value: unknown): value is JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isIso = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}.*(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
  !Number.isNaN(Date.parse(value));
const isMoney = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

function isGeoPoint(value: unknown): value is JsonRecord {
  if (!isObject(value)) return false;
  return typeof value.latitude === 'number' && Number.isFinite(value.latitude) &&
    value.latitude >= -90 && value.latitude <= 90 &&
    typeof value.longitude === 'number' && Number.isFinite(value.longitude) &&
    value.longitude >= -180 && value.longitude <= 180 &&
    (value.accuracy_meters === undefined ||
      (typeof value.accuracy_meters === 'number' && Number.isFinite(value.accuracy_meters) && value.accuracy_meters >= 0)) &&
    (value.captured_at === undefined || isIso(value.captured_at));
}

function uniqueDuplicates(values: string[]): string[] {
  const seen = new Set<string>();
  const duplicate = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) duplicate.add(value);
    seen.add(value);
  }
  return [...duplicate];
}

/** Valida el esquema y consistencia antes de aceptar una jornada. */
export function validateWorkday(raw: unknown): WorkdayValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  const fail = (): WorkdayValidation => ({ errors, warnings, workday: null });
  if (!isObject(raw)) {
    errors.push('El archivo no es un objeto JSON');
    return fail();
  }

  const need = (owner: unknown, key: string, predicate: (value: unknown) => boolean, where: string): unknown => {
    const value = isObject(owner) ? owner[key] : undefined;
    if (!predicate(value)) errors.push(`${where}.${key} falta o no es válido`);
    return value;
  };
  const isArray = (value: unknown): value is unknown[] => Array.isArray(value);
  const isNullableString = (value: unknown): boolean => value === null || isNonEmptyString(value);
  if (raw.schema_version !== 1) errors.push(`schema_version no soportada: ${String(raw.schema_version)}`);
  need(raw, 'export_id', isNonEmptyString, 'raíz');
  need(raw, 'exported_at', isIso, 'raíz');
  need(raw, 'source', isObject, 'raíz');
  need(raw, 'customers_registered', isArray, 'raíz');
  need(raw, 'visits', isArray, 'raíz');
  need(raw, 'sales', isArray, 'raíz');

  const worker = need(raw, 'worker', isObject, 'raíz');
  need(worker, 'id', isNonEmptyString, 'worker');
  need(worker, 'name', isNonEmptyString, 'worker');
  if (isObject(worker) && worker.phone !== undefined && !isNullableString(worker.phone)) {
    errors.push('worker.phone debe ser texto o null');
  }
  need(raw.source, 'application', isNonEmptyString, 'source');
  need(raw.source, 'device_id', isNonEmptyString, 'source');

  const shift = need(raw, 'shift', isObject, 'raíz');
  need(shift, 'id', isNonEmptyString, 'shift');
  need(shift, 'opened_at', isIso, 'shift');
  need(shift, 'closed_at', isIso, 'shift');
  need(shift, 'timezone', isNonEmptyString, 'shift');
  if (isObject(shift)) {
    for (const key of ['start_location', 'end_location']) {
      if (shift[key] !== null && shift[key] !== undefined && !isGeoPoint(shift[key])) {
        errors.push(`shift.${key} no es una coordenada válida`);
      }
    }
    if (shift.breaks === undefined) {
      warnings.push('La jornada no declara descansos: el trayecto podría incluir el almuerzo');
    } else if (isArray(shift.breaks)) {
      shift.breaks.forEach((item, index) => {
        const where = `shift.breaks[${index}]`;
        if (!isObject(item)) {
          errors.push(`${where} debe ser un objeto`);
          return;
        }
        if (!['lunch', 'rest', 'other'].includes(String(item.kind))) errors.push(`${where}.kind no es válido`);
        need(item, 'started_at', isIso, where);
        need(item, 'ended_at', isIso, where);
      });
    } else {
      errors.push('shift.breaks debe ser una lista');
    }
  }

  if (raw.route !== null && raw.route !== undefined) {
    if (!isObject(raw.route)) errors.push('route debe ser un objeto o null');
    else {
      need(raw.route, 'id', isNonEmptyString, 'route');
      need(raw.route, 'name', isNonEmptyString, 'route');
      if (!Array.isArray(raw.route.stops)) errors.push('route.stops debe ser una lista');
      else raw.route.stops.forEach((stop, index) => {
        const where = `route.stops[${index}]`;
        if (!isObject(stop)) {
          errors.push(`${where} debe ser un objeto`);
          return;
        }
        if (!Number.isSafeInteger(stop.sequence) || (stop.sequence as number) < 1) errors.push(`${where}.sequence debe ser positivo`);
        need(stop, 'customer_key', isNonEmptyString, where);
        need(stop, 'customer_name', isNonEmptyString, where);
        if (stop.location !== undefined && !isGeoPoint(stop.location)) errors.push(`${where}.location no es válida`);
      });
    }
  }
  if (raw.cash !== null && raw.cash !== undefined) {
    if (!isObject(raw.cash)) errors.push('cash debe ser un objeto o null');
    else {
      for (const key of ['opening_amount', 'closing_expected', 'closing_counted']) need(raw.cash, key, isMoney, 'cash');
      need(raw.cash, 'notes', isNullableString, 'cash');
    }
  }

  if (Array.isArray(raw.customers_registered)) {
    raw.customers_registered.forEach((customer, index) => {
      const where = `customers_registered[${index}]`;
      if (!isObject(customer)) {
        errors.push(`${where} debe ser un objeto`);
        return;
      }
      for (const key of ['key', 'name', 'created_by_worker_id']) need(customer, key, isNonEmptyString, where);
      need(customer, 'registered_at', isIso, where);
      for (const key of ['document_type', 'document_number', 'phone', 'email', 'address']) {
        if (!isNullableString(customer[key])) errors.push(`${where}.${key} debe ser texto o null`);
      }
      if (customer.city !== undefined && !isNullableString(customer.city)) {
        errors.push(`${where}.city debe ser texto o null`);
      }
      if (customer.location !== null && customer.location !== undefined && !isGeoPoint(customer.location)) {
        errors.push(`${where}.location no es válida`);
      }
    });
  }

  if (Array.isArray(raw.visits)) {
    raw.visits.forEach((visit, index) => {
      const where = `visits[${index}]`;
      if (!isObject(visit)) {
        errors.push(`${where} debe ser un objeto`);
        return;
      }
      need(visit, 'id', isNonEmptyString, where);
      need(visit, 'arrived_at', isIso, where);
      if (visit.departed_at !== null && visit.departed_at !== undefined) need(visit, 'departed_at', isIso, where);
      if (!Number.isSafeInteger(visit.sequence) || (visit.sequence as number) < 1) errors.push(`${where}.sequence debe ser positivo`);
      if (visit.planned_stop !== null && (!Number.isSafeInteger(visit.planned_stop) || (visit.planned_stop as number) < 1)) {
        errors.push(`${where}.planned_stop debe ser positivo o null`);
      }
      if (!isNullableString(visit.customer_key) || !isNullableString(visit.customer_name)) errors.push(`${where}: los datos del cliente deben ser texto o null`);
      if (!['gps', 'manual'].includes(String(visit.checkin_method))) errors.push(`${where}.checkin_method no es válido`);
      if (visit.location !== null && !isGeoPoint(visit.location)) errors.push(`${where}.location no es válida`);
      if (!OUTCOMES.includes(visit.outcome as VisitOutcome)) errors.push(`${where}.outcome no es válido`);
      if (visit.no_sale_reason !== null && !['closed', 'has_stock', 'price', 'owner_absent', 'other'].includes(String(visit.no_sale_reason))) {
        errors.push(`${where}.no_sale_reason no es válido`);
      }
      if (!isNullableString(visit.notes)) errors.push(`${where}.notes debe ser texto o null`);
    });
  }

  if (Array.isArray(raw.sales)) {
    raw.sales.forEach((sale, index) => {
      const where = `sales[${index}]`;
      if (!isObject(sale)) {
        errors.push(`${where} debe ser un objeto`);
        return;
      }
      for (const key of ['id', 'invoice']) need(sale, key, isNonEmptyString, where);
      need(sale, 'created_at', isIso, where);
      if (sale.delivery_date !== undefined && sale.delivery_date !== null && !isIso(sale.delivery_date)) {
        errors.push(`${where}.delivery_date debe ser una fecha ISO o null`);
      }
      if (sale.observations !== undefined && !isNullableString(sale.observations)) {
        errors.push(`${where}.observations debe ser texto o null`);
      }
      if (!isNullableString(sale.visit_id) || !isNullableString(sale.customer_key)) errors.push(`${where}: las referencias deben ser texto o null`);
      if (!SALE_STATUSES.includes(sale.status as typeof SALE_STATUSES[number])) errors.push(`${where}.status no es válido`);
      for (const key of ['subtotal', 'discount', 'tax', 'total']) need(sale, key, isMoney, where);
      if (!Array.isArray(sale.items)) errors.push(`${where}.items debe ser una lista`);
      else sale.items.forEach((line, lineIndex) => {
        const lineWhere = `${where}.items[${lineIndex}]`;
        if (!isObject(line)) {
          errors.push(`${lineWhere} debe ser un objeto`);
          return;
        }
        need(line, 'barcode', isNonEmptyString, lineWhere);
        need(line, 'name', isNonEmptyString, lineWhere);
        if (!Number.isSafeInteger(line.quantity) || (line.quantity as number) <= 0) errors.push(`${lineWhere}.quantity debe ser un entero positivo`);
        for (const key of ['unit_price', 'discount', 'tax', 'subtotal']) need(line, key, isMoney, lineWhere);
      });
      if (!Array.isArray(sale.payments)) errors.push(`${where}.payments debe ser una lista`);
      else sale.payments.forEach((payment, paymentIndex) => {
        const paymentWhere = `${where}.payments[${paymentIndex}]`;
        if (!isObject(payment)) {
          errors.push(`${paymentWhere} debe ser un objeto`);
          return;
        }
        need(payment, 'amount', isMoney, paymentWhere);
        // Un pago sin método (cobro «Pagado») se tolera: se cuenta como efectivo no declarado.
        if (payment.method !== undefined && payment.method !== null && !METHODS.includes(payment.method as PaymentMethod)) {
          errors.push(`${paymentWhere}.method no es válido`);
        }
      });
    });
  }

  if (raw.summary !== undefined && raw.summary !== null) {
    if (!isObject(raw.summary)) errors.push('summary debe ser un objeto');
    else {
      for (const key of ['visits_count', 'sales_count', 'sales_total']) {
        if (!Number.isSafeInteger(raw.summary[key]) || (raw.summary[key] as number) < 0) errors.push(`summary.${key} debe ser un entero no negativo`);
      }
    }
  }
  if (errors.length > 0) return fail();

  const workday = {
    ...raw,
    route: raw.route ?? null,
    cash: raw.cash ?? null,
    shift: { ...(raw.shift as JsonRecord), breaks: (raw.shift as JsonRecord).breaks ?? [] },
  } as unknown as WorkdayExport;
  checkConsistency(workday, errors, warnings);
  return { errors, warnings, workday: errors.length > 0 ? null : workday };
}

function checkConsistency(w: WorkdayExport, errors: string[], warnings: string[]): void {
  const opened = ms(w.shift.opened_at);
  const closed = ms(w.shift.closed_at);
  if (closed <= opened) errors.push('shift.closed_at debe ser posterior a shift.opened_at');

  for (const id of uniqueDuplicates(w.visits.map(v => v.id))) errors.push(`Visita repetida: ${id}`);
  for (const id of uniqueDuplicates(w.sales.map(s => s.id))) errors.push(`Venta repetida: ${id}`);
  for (const id of uniqueDuplicates(w.sales.map(s => s.invoice))) errors.push(`Factura repetida: ${id}`);
  for (const id of uniqueDuplicates(w.customers_registered.map(c => c.key))) errors.push(`Cliente repetido: ${id}`);

  const outsideShift = (iso: string) => ms(iso) < opened - CLOCK_TOLERANCE_MS || ms(iso) > closed + CLOCK_TOLERANCE_MS;
  const visitIds = new Set(w.visits.map(v => v.id));
  const customerKeys = new Set(w.customers_registered.map(c => c.key));
  const knownKey = (key: string) => customerKeys.has(key) || DOCUMENT_KEY.test(key);
  const stopNumbers = new Set(w.route?.stops.map(stop => stop.sequence) ?? []);

  for (const visit of w.visits) {
    if (visit.departed_at && ms(visit.departed_at) < ms(visit.arrived_at)) errors.push(`Visita ${visit.id}: la salida es anterior a la llegada`);
    if (!visit.departed_at) warnings.push(`Visita ${visit.id}: sin hora de salida (dato incompleto)`);
    if (outsideShift(visit.arrived_at)) warnings.push(`Visita ${visit.id}: fuera del horario de la jornada; revisa el reloj del dispositivo`);
    if (visit.customer_key && !knownKey(visit.customer_key)) errors.push(`Visita ${visit.id}: cliente desconocido ${visit.customer_key}`);
    if (visit.planned_stop !== null && !stopNumbers.has(visit.planned_stop)) errors.push(`Visita ${visit.id}: la parada ${visit.planned_stop} no existe en la ruta`);
    if (visit.outcome === 'no_sale' && !visit.no_sale_reason) warnings.push(`Visita ${visit.id}: sin motivo de no venta`);
  }
  for (const id of uniqueDuplicates(w.visits.map(v => String(v.sequence)))) warnings.push(`Orden de visita repetido: ${id}`);

  const salesByVisit = new Map<string, number>();
  // Lo fiado de cada venta (`creditSales[].saleId`): pagado + fiado = total.
  const creditBySale = new Map<string, number>();
  for (const credit of w.creditSales ?? []) {
    if (credit && typeof credit.saleId === 'string' && Number.isSafeInteger(credit.amount) && credit.amount > 0) {
      creditBySale.set(credit.saleId, (creditBySale.get(credit.saleId) ?? 0) + credit.amount);
    }
  }
  for (const sale of w.sales) {
    if (sale.visit_id) {
      if (!visitIds.has(sale.visit_id)) errors.push(`Venta ${sale.id}: la visita ${sale.visit_id} no existe`);
      salesByVisit.set(sale.visit_id, (salesByVisit.get(sale.visit_id) ?? 0) + 1);
    }
    if (sale.customer_key && !knownKey(sale.customer_key)) errors.push(`Venta ${sale.id}: cliente desconocido ${sale.customer_key}`);
    if (outsideShift(sale.created_at)) warnings.push(`Venta ${sale.id}: fuera del horario de la jornada`);
    for (const line of sale.items) {
      if (line.quantity * line.unit_price - line.discount !== line.subtotal) errors.push(`Venta ${sale.id}: el subtotal de ${line.barcode} no cuadra`);
    }
    // Igual que el servidor: subtotal bruto, descuento total (incluye los de línea) e IVA
    // incluido en el total (lo recalcula el administrador).
    if (sum(sale.items.map(line => line.quantity * line.unit_price)) !== sale.subtotal) errors.push(`Venta ${sale.id}: el subtotal no coincide con sus productos`);
    if (sale.discount < sum(sale.items.map(line => line.discount))) errors.push(`Venta ${sale.id}: el descuento es menor que la suma de descuentos por producto`);
    if (sale.subtotal - sale.discount !== sale.total) errors.push(`Venta ${sale.id}: el total no cuadra (subtotal − descuento)`);
    // Lo pagado + lo fiado (creditSales por saleId) debe sumar el total.
    if (sale.status === 'completed' && sum(sale.payments.map(payment => payment.amount)) + (creditBySale.get(sale.id) ?? 0) !== sale.total) {
      errors.push(`Venta ${sale.id}: los pagos no suman el total`);
    }
  }
  for (const visit of w.visits) {
    const count = salesByVisit.get(visit.id) ?? 0;
    if (visit.outcome === 'invoiced' && count === 0) warnings.push(`Visita ${visit.id}: marcada como facturada pero sin ventas`);
    if (visit.outcome !== 'invoiced' && count > 0) warnings.push(`Visita ${visit.id}: tiene ventas pero su resultado es ${visit.outcome}`);
  }

  if (w.summary) {
    const completed = w.sales.filter(sale => sale.status === 'completed');
    if (w.summary.visits_count !== w.visits.length ||
      w.summary.sales_count !== completed.length ||
      w.summary.sales_total !== sum(completed.map(sale => sale.total))) {
      warnings.push('El resumen declarado no coincide con los datos; se usarán los recalculados');
    }
  }
}

/**
 * Fiado de una jornada: lo que los clientes quedaron debiendo en sus ventas COMPLETADAS.
 * Una venta anulada no deja fiado. Así Vendido = Cobrado + Fiado.
 */
export function creditTotalOf(workday: Pick<WorkdayExport, 'sales' | 'creditSales'>): number {
  const completed = new Set(workday.sales.filter(sale => sale.status === 'completed').map(sale => sale.id));
  return sum((workday.creditSales ?? []).filter(credit => completed.has(credit.saleId)).map(credit => credit.amount));
}

const emptyOutcomes = (): Record<VisitOutcome, number> => ({
  invoiced: 0, closed: 0, no_sale: 0, not_found: 0, rescheduled: 0,
});

export function computeWorkdayStats(w: WorkdayExport): WorkdayStats {
  const opened = ms(w.shift.opened_at);
  const closed = ms(w.shift.closed_at);
  const breaks = w.shift.breaks;
  const shiftMs = Math.max(0, closed - opened);
  const breakMs = sum(breaks.map(item => breakOverlap(opened, closed, [item])));
  const visits = [...w.visits].sort((a, b) => ms(a.arrived_at) - ms(b.arrived_at));
  const completed = w.sales.filter(sale => sale.status === 'completed');
  const customerName = (key: string | null, fallback: string | null): string =>
    fallback ?? w.customers_registered.find(customer => customer.key === key)?.name ??
    w.route?.stops.find(stop => stop.customer_key === key)?.customer_name ?? 'Sin identificar';

  const visitStats: VisitStat[] = visits.map((visit, index) => {
    const previous = visits[index - 1];
    const arrived = ms(visit.arrived_at);
    let travelBeforeMs: number | null = null;
    if (previous?.departed_at) {
      const from = ms(previous.departed_at);
      travelBeforeMs = Math.max(0, arrived - from - breakOverlap(from, arrived, breaks));
    }
    const sales = completed.filter(sale => sale.visit_id === visit.id);
    const firstSale = sales.length > 0 ? Math.min(...sales.map(sale => ms(sale.created_at))) : null;
    return {
      visitId: visit.id,
      sequence: visit.sequence,
      customerName: customerName(visit.customer_key, visit.customer_name),
      arrivedAt: visit.arrived_at,
      departedAt: visit.departed_at,
      durationMs: visit.departed_at ? Math.max(0, ms(visit.departed_at) - arrived) : null,
      travelBeforeMs,
      outcome: visit.outcome,
      noSaleReason: visit.no_sale_reason,
      timeToSaleMs: firstSale === null ? null : Math.max(0, firstSale - arrived),
      saleTotal: sum(sales.map(sale => sale.total)),
      plannedStop: visit.planned_stop,
    };
  });

  const byOutcome = emptyOutcomes();
  const noSaleReasons: Record<string, number> = {};
  for (const visit of visits) {
    byOutcome[visit.outcome] += 1;
    if (visit.outcome !== 'invoiced') {
      const reason = visit.no_sale_reason ?? (visit.outcome === 'closed' ? 'closed' : 'unknown');
      noSaleReasons[reason] = (noSaleReasons[reason] ?? 0) + 1;
    }
  }

  const durations = visitStats.map(visit => visit.durationMs).filter((value): value is number => value !== null);
  const travelGapsMs = travelGaps(visits, breaks);
  const inStoreMs = sum(durations);
  const travelMs = sum(travelGapsMs);
  const otherMs = Math.max(0, shiftMs - breakMs - inStoreMs - travelMs);
  const points = [w.shift.start_location, ...visits.map(visit => visit.location), w.shift.end_location]
    .filter((point): point is NonNullable<typeof point> => Boolean(point));
  let distanceKm = 0;
  for (let i = 0; i < points.length - 1; i++) distanceKm += haversineKm(points[i], points[i + 1]);

  const byMethod: Record<PaymentMethod, number> = { cash: 0, card: 0, transfer: 0 };
  // «Pagado» sin método (declared:false o sin método) no se mezcla con el efectivo elegido:
  // el cuadre de efectivo no lo cuenta y se muestra en una línea aparte.
  let undeclared = 0;
  for (const sale of completed) {
    for (const payment of sale.payments) {
      if (payment.declared === false || payment.method === undefined || payment.method === null) undeclared += payment.amount;
      else byMethod[payment.method] += payment.amount;
    }
  }
  const salesTotal = sum(completed.map(sale => sale.total));
  const fieldHours = Math.max(0, shiftMs - breakMs) / HOUR_MS;
  const stops = w.route?.stops ?? [];
  const visitedStops = new Set(visits.map(visit => visit.planned_stop).filter((stop): stop is number => stop !== null));
  const missedStops = stops.filter(stop => !visitedStops.has(stop.sequence));
  const first = visits[0];
  const lastDeparture = visits[visits.length - 1]?.departed_at ?? null;

  return {
    shiftId: w.shift.id,
    workerId: w.worker.id,
    workerName: w.worker.name,
    date: w.shift.opened_at.slice(0, 10),
    shiftMs,
    breakMs,
    visits: visits.length,
    byOutcome,
    invoicedVisits: byOutcome.invoiced,
    conversion: visits.length > 0 ? byOutcome.invoiced / visits.length : 0,
    noSaleReasons,
    incompleteVisits: visits.filter(visit => !visit.departed_at).length,
    inStoreMs,
    travelMs,
    otherMs,
    travelGapsMs,
    avgTravelMs: average(travelGapsMs),
    maxTravelMs: travelGapsMs.length > 0 ? Math.max(...travelGapsMs) : null,
    avgVisitMs: average(durations),
    firstVisitDelayMs: first ? Math.max(0, ms(first.arrived_at) - opened) : null,
    lastVisitToCloseMs: lastDeparture ? Math.max(0, closed - ms(lastDeparture)) : null,
    distanceKm: Math.round(distanceKm * 10) / 10,
    avgSpeedKmh: travelMs > 0 && distanceKm > 0 ? Math.round((distanceKm / (travelMs / HOUR_MS)) * 10) / 10 : null,
    salesCount: completed.length,
    salesTotal,
    creditTotal: creditTotalOf(w),
    avgTicket: completed.length > 0 ? Math.round(salesTotal / completed.length) : 0,
    salesPerFieldHour: fieldHours > 0 ? Math.round(salesTotal / fieldHours) : 0,
    byMethod,
    undeclared,
    newCustomers: w.customers_registered.length,
    plan: {
      planned: stops.length,
      visitedPlanned: stops.length - missedStops.length,
      outOfRoute: visits.filter(visit => visit.planned_stop === null).length,
      adherence: stops.length > 0 ? (stops.length - missedStops.length) / stops.length : null,
      missedStops,
    },
    visitStats,
  };
}

/**
 * El celular manda la visita al vender y otra vez al marcar la salida, con la misma hora de
 * llegada: queda una sola, con la salida y sin perder ventas.
 */
function joinRepeatedVisits(workdays: WorkdayExport[]): WorkdayExport[] {
  const kept = new Map<string, WorkdayExport['visits'][number]>();
  const renamed = new Map<string, string>();
  const keyOf = (workday: WorkdayExport, visit: WorkdayExport['visits'][number]) =>
    visit.customer_key ? `${workday.worker.id}|${visit.customer_key}|${visit.arrived_at}` : visit.id;

  for (const workday of workdays) {
    for (const visit of workday.visits) {
      const key = keyOf(workday, visit);
      const first = kept.get(key);
      if (!first) { kept.set(key, visit); continue; }
      renamed.set(visit.id, first.id);
      const sold = first.outcome === 'invoiced' || visit.outcome === 'invoiced';
      kept.set(key, {
        ...first,
        departed_at: first.departed_at ?? visit.departed_at,
        outcome: sold ? 'invoiced' : visit.outcome,
        no_sale_reason: sold ? null : visit.no_sale_reason,
        notes: first.notes ?? visit.notes,
      });
    }
  }
  if (renamed.size === 0) return workdays;

  return workdays.map(workday => {
    const visits = workday.visits.flatMap(visit => renamed.has(visit.id) ? [] : [kept.get(keyOf(workday, visit))!]);
    const sales = workday.sales.map(sale => sale.visit_id && renamed.has(sale.visit_id)
      ? { ...sale, visit_id: renamed.get(sale.visit_id)! } : sale);
    return { ...workday, visits, sales };
  });
}

/**
 * El celular envía cada venta o visita apenas ocurre: para verlas como un día se juntan
 * por vendedor, sin perder ningún paso (dos informes o dos ventas son dos paradas).
 */
export function mergeByWorker(workdays: WorkdayExport[]): WorkdayExport[] {
  const groups = new Map<string, WorkdayExport[]>();
  for (const workday of workdays) {
    const group = groups.get(workday.worker.id);
    if (group) group.push(workday);
    else groups.set(workday.worker.id, [workday]);
  }
  return [...groups.values()].map(group => {
    if (group.length === 1) return group[0];
    const ordered = [...group].sort((a, b) => a.shift.opened_at.localeCompare(b.shift.opened_at));
    const joined = joinRepeatedVisits(ordered);
    const visits = joined.flatMap(item => item.visits)
      .sort((a, b) => a.arrived_at.localeCompare(b.arrived_at))
      .map((visit, index) => ({ ...visit, sequence: index + 1 }));
    const sales = joined.flatMap(item => item.sales).sort((a, b) => a.created_at.localeCompare(b.created_at));
    const customers = new Map(ordered.flatMap(item => item.customers_registered).map(item => [item.key, item]));
    const completed = sales.filter(sale => sale.status === 'completed');
    // Los fiados de TODAS las jornadas del día (`...ordered[0]` solo traería los de la primera).
    const credits = ordered.flatMap(item => item.creditSales ?? []);
    const payments = ordered.flatMap(item => item.creditPayments ?? []);
    return {
      ...ordered[0],
      shift: { ...ordered[0].shift, closed_at: ordered.map(item => item.shift.closed_at).sort().reverse()[0] },
      visits,
      sales,
      ...(ordered.some(item => item.creditSales !== undefined) ? { creditSales: credits } : {}),
      ...(payments.length > 0 ? { creditPayments: payments } : {}),
      customers_registered: [...customers.values()],
      summary: {
        visits_count: visits.length,
        sales_count: completed.length,
        sales_total: completed.reduce((total, sale) => total + sale.total, 0),
      },
    };
  });
}

export function consolidate(workdays: WorkdayExport[]): ConsolidatedStats {
  const stats = joinRepeatedVisits(workdays).map(computeWorkdayStats);
  const byMethod: Record<PaymentMethod, number> = { cash: 0, card: 0, transfer: 0 };
  let undeclared = 0;
  const noSaleReasons: Record<string, number> = {};
  const byHour = Array.from({ length: 24 }, (_, hour) => ({ hour, sales: 0, total: 0 }));
  const products = new Map<string, ProductRow>();
  for (const item of stats) {
    for (const method of METHODS) byMethod[method] += item.byMethod[method];
    undeclared += item.undeclared;
    for (const [reason, count] of Object.entries(item.noSaleReasons)) noSaleReasons[reason] = (noSaleReasons[reason] ?? 0) + count;
  }
  for (const workday of workdays) {
    for (const sale of workday.sales.filter(item => item.status === 'completed')) {
      const bucket = byHour[Number(sale.created_at.slice(11, 13))];
      if (bucket) { bucket.sales += 1; bucket.total += sale.total; }
      for (const line of sale.items) {
        const row = products.get(line.barcode) ?? { barcode: line.barcode, name: line.name, quantity: 0, revenue: 0 };
        row.quantity += line.quantity;
        row.revenue += line.subtotal;
        products.set(line.barcode, row);
      }
    }
  }

  const workerIds = [...new Set(stats.map(item => item.workerId))];
  const byWorker: WorkerRow[] = workerIds.map(id => {
    const own = stats.filter(item => item.workerId === id);
    const visits = sum(own.map(item => item.visits));
    const salesCount = sum(own.map(item => item.salesCount));
    const salesTotal = sum(own.map(item => item.salesTotal));
    const planned = sum(own.map(item => item.plan.planned));
    return {
      creditTotal: sum(own.map(item => item.creditTotal)),
      workerId: id,
      name: own[0].workerName,
      workdays: own.length,
      visits,
      conversion: visits > 0 ? sum(own.map(item => item.invoicedVisits)) / visits : 0,
      salesCount,
      salesTotal,
      avgTicket: salesCount > 0 ? Math.round(salesTotal / salesCount) : 0,
      avgTravelMs: average(own.flatMap(item => item.travelGapsMs)),
      avgVisitMs: average(own.flatMap(item => item.visitStats.map(visit => visit.durationMs).filter((value): value is number => value !== null))),
      planAdherence: planned > 0 ? sum(own.map(item => item.plan.visitedPlanned)) / planned : null,
    };
  }).sort((a, b) => b.salesTotal - a.salesTotal);

  const visits = sum(stats.map(item => item.visits));
  const invoicedVisits = sum(stats.map(item => item.invoicedVisits));
  const salesCount = sum(stats.map(item => item.salesCount));
  const salesTotal = sum(stats.map(item => item.salesTotal));
  const gaps = stats.flatMap(item => item.travelGapsMs);
  const planned = sum(stats.map(item => item.plan.planned));
  return {
    workdays: workdays.length,
    workers: workerIds.length,
    visits,
    invoicedVisits,
    conversion: visits > 0 ? invoicedVisits / visits : 0,
    salesCount,
    salesTotal,
    creditTotal: sum(stats.map(item => item.creditTotal)),
    avgTicket: salesCount > 0 ? Math.round(salesTotal / salesCount) : 0,
    byMethod,
    undeclared,
    newCustomers: sum(stats.map(item => item.newCustomers)),
    noSaleReasons,
    byHour,
    avgTravelMs: average(gaps),
    maxTravelMs: gaps.length > 0 ? Math.max(...gaps) : null,
    avgVisitMs: average(stats.flatMap(item => item.visitStats.map(visit => visit.durationMs).filter((value): value is number => value !== null))),
    planAdherence: planned > 0 ? sum(stats.map(item => item.plan.visitedPlanned)) / planned : null,
    byWorker,
    topProducts: [...products.values()].sort((a, b) => b.revenue - a.revenue).slice(0, 10),
  };
}

/** Las anulaciones y reembolsos no descuentan existencias en esta primera versión mock. */
export function stockImpact(workdays: WorkdayExport[], catalog: CatalogEntry[]): StockImpactRow[] {
  const sold = new Map<string, { name: string; quantity: number }>();
  for (const workday of workdays) {
    for (const sale of workday.sales.filter(item => item.status === 'completed')) {
      for (const line of sale.items) {
        const row = sold.get(line.barcode) ?? { name: line.name, quantity: 0 };
        row.quantity += line.quantity;
        sold.set(line.barcode, row);
      }
    }
  }
  return [...sold.entries()].map(([barcode, row]) => {
    const entry = catalog.find(item => item.barcode === barcode);
    const after = entry ? entry.stock - row.quantity : null;
    return {
      barcode,
      name: entry?.name ?? row.name,
      quantity: row.quantity,
      before: entry?.stock ?? null,
      after,
      known: Boolean(entry),
      negative: after !== null && after < 0,
    };
  }).sort((a, b) => Number(b.negative) - Number(a.negative) || a.name.localeCompare(b.name, 'es-CO'));
}

export function applyStockImpact(catalog: CatalogEntry[], impact: StockImpactRow[]): CatalogEntry[] {
  return catalog.map(entry => {
    const row = impact.find(item => item.barcode === entry.barcode);
    return row && row.after !== null ? { ...entry, stock: row.after } : entry;
  });
}

export interface ImportFile {
  fileName: string;
  raw: unknown;
  parseError?: string;
}

export interface ImportOptions {
  expectedWorkerId?: string;
  knownWorkerIds?: string[];
  /** Todos los registrados, también los de baja: para avisar de un ID casi igual. */
  registeredWorkerIds?: string[];
  /** Identidad de esta base de datos (`base_id` del inventario). */
  baseId?: string;
}

/** `base_id` ausente o vacío se acepta; presente y distinto, no. El PC (Rust) lo vuelve a comprobar. */
function isFromOtherDatabase(raw: unknown, baseId: string | undefined): boolean {
  const claimed = (raw as { base_id?: unknown } | null | undefined)?.base_id;
  if (!baseId || claimed === undefined || claimed === null) return false;
  if (typeof claimed !== 'string') return true;
  return claimed.trim() !== '' && claimed.trim().toLowerCase() !== baseId.toLowerCase();
}

export function previewImport(
  files: ImportFile[],
  existing: WorkdayExport[],
  catalog: CatalogEntry[],
  options: ImportOptions = {},
): ImportPreview {
  const seenShifts = new Set(existing.map(workday => workday.shift.id));
  const seenExports = new Set(existing.map(workday => workday.export_id));
  const seenSales = new Set(existing.flatMap(workday => workday.sales.map(sale => sale.id)));
  const seenCustomers = new Set(existing.flatMap(workday => workday.customers_registered.map(customer => customer.key)));
  const accepted: WorkdayExport[] = [];
  const items: ImportPreviewItem[] = files.map(file => {
    const base = { fileName: file.fileName, workday: null, stats: null, newCustomers: 0 };
    if (file.parseError) {
      return { ...base, status: 'invalid', reason: 'JSON mal formado', errors: [file.parseError], warnings: [] };
    }
    const { errors, warnings, workday } = validateWorkday(file.raw);
    if (!workday) return { ...base, status: 'invalid', reason: 'No pasó la validación', errors, warnings };
    if (isFromOtherDatabase(file.raw, options.baseId)) {
      return { ...base, workday, status: 'invalid', reason: OTHER_DATABASE_REASON, errors, warnings };
    }
    if (options.expectedWorkerId && workday.worker.id !== options.expectedWorkerId) {
      return {
        ...base,
        workday,
        status: 'invalid',
        reason: 'El JSON pertenece a otro trabajador',
        errors: [`El perfil seleccionado es ${options.expectedWorkerId}, pero el archivo indica ${workday.worker.id}`],
        warnings,
      };
    }
    if (options.knownWorkerIds && !options.knownWorkerIds.includes(workday.worker.id)) {
      return {
        ...base,
        workday,
        status: 'invalid',
        reason: 'El trabajador aún no está creado',
        errors: [`Crea primero el perfil con ID ${workday.worker.id}`],
        warnings,
      };
    }
    if (seenShifts.has(workday.shift.id) || seenExports.has(workday.export_id)) {
      return { ...base, workday, status: 'duplicate', reason: 'Esta jornada ya fue importada', errors, warnings };
    }
    const clash = workday.sales.find(sale => seenSales.has(sale.id));
    if (clash) {
      return { ...base, workday, status: 'duplicate', reason: `La venta ${clash.id} ya existe en otra jornada`, errors, warnings };
    }
    const similar = similarWorkerId(workday.worker.id, options.registeredWorkerIds ?? []);
    if (similar !== null) {
      warnings.unshift(`El ID «${workday.worker.id}» no existe, pero se parece a «${similar}». Se creará otro vendedor: revisa el ID en el celular antes de agregar.`);
    }
    const newCustomers = workday.customers_registered.filter(customer => !seenCustomers.has(customer.key));
    if (newCustomers.length < workday.customers_registered.length) warnings.push('Algunos clientes ya estaban registrados; no se duplicarán');
    seenShifts.add(workday.shift.id);
    seenExports.add(workday.export_id);
    workday.sales.forEach(sale => seenSales.add(sale.id));
    workday.customers_registered.forEach(customer => seenCustomers.add(customer.key));
    accepted.push(workday);
    return {
      fileName: file.fileName,
      status: 'ready',
      reason: null,
      errors,
      warnings,
      workday,
      stats: computeWorkdayStats(workday),
      newCustomers: newCustomers.length,
    };
  });
  return { items, accepted, stockImpact: stockImpact(accepted, catalog) };
}

/** Abonos de fiado cobrados en efectivo: el vendedor los entrega junto con lo cobrado de las ventas. */
export const cashAbonosOf = (workday: Pick<WorkdayExport, 'creditPayments'>): number =>
  (workday.creditPayments ?? []).filter(payment => (payment.method ?? 'cash') === 'cash').reduce((sum, payment) => sum + payment.amount, 0);
