import type { SaleDetail } from '../types';
import type {
  CatalogEntry, CreditSaleExport, SaleEditExport, SaleEditRecord, WorkdayCustomer, WorkdayExport, WorkdaySale,
  WorkdayVisit, WorkerProfile,
} from '../types/workforce';
import type { RouteStore } from './routeStores';
import type { WorkerStoreReport } from './workerStoreReports';
import type { VisitTiming } from './visitLog';
import { kindOfReason, toExportReport, type ReturnReportRecord } from './returnReports';
import { toExportDelivery, type DeliveryResultRecord } from './deliveryResults';
import { NO_CAPABILITIES, type PcCapabilities } from './pcCapabilities';
import { safeOptional, safeText } from './exportText';
import { grossOfItem, hasFractionalItems, hasFractionalWire, netOfItem, wireQuantity } from './fractionalWire';
import { MAX_CREDIT_PAYMENTS_PER_WORKDAY, toExportCreditPayment, type CreditPaymentRecord } from './credits';

export interface MobileSale {
  sale: SaleDetail;
  /** Código de barras por `variant_id`. */
  barcodes: Record<number, string>;
}

export interface WorkdayInput {
  worker: WorkerProfile;
  /** Ventas hechas en el celular que todavía no se han enviado. */
  sales: MobileSale[];
  /** Informes de visita que todavía no se han enviado. */
  reports: WorkerStoreReport[];
  stores: RouteStore[];
  now: Date;
  /** Llegadas y salidas marcadas; las ya enviadas solo dan la hora de llegada. */
  timings?: VisitTiming[];
  /** `snapshot_id` del último inventario cargado, si lo trae. */
  catalogSnapshotId?: string;
  /** Informes de devolución que todavía no viajan en ninguna jornada. */
  returnReports?: ReturnReportRecord[];
  /** Resultados de entrega que todavía no viajan en ninguna jornada. */
  deliveryResults?: DeliveryResultRecord[];
  /** Ediciones de ventas ya enviadas que todavía no viajan en ninguna jornada. */
  saleEdits?: SaleEditRecord[];
  /**
   * Abonos a fiados que todavía no viajan. Solo se emiten con la capacidad `fiados`, y el que llama ya
   * descartó los de fiados que el PC aún no conoce (ni enviados ni en estas jornadas).
   */
  creditPayments?: CreditPaymentRecord[];
  /**
   * Lo que el PC declaró entender. Lo que no declara NO se emite (se queda pendiente en el celular,
   * sin perderse): ventas con fiado sin `fiados`, ediciones sin `saleEdits`, informes `regret` sin `regret`
   * y la atribución a venta de los informes sin `returnAttribution`. Ausente = PC viejo = todo apagado.
   */
  capabilities?: PcCapabilities;
  /** `base_id` del último inventario aplicado (identidad de la base del PC). */
  baseId?: string;
}

/** Hash de 64 bits (dos FNV-1a de 32) en 16 caracteres hex; solo para ids estables, no es criptográfico. */
export function stableHash(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ 0xdeadbeef;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 0x01000193) >>> 0;
    b = Math.imul(b ^ code, 0x85ebca6b) >>> 0;
    b = (b ^ (b >>> 13)) >>> 0;
  }
  return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0');
}

/**
 * Id de la visita: depende del trabajador, el día, la tienda y la hora de llegada, NO de la jornada
 * (cuyo id lleva el sello de cierre). Así la misma llegada reenviada en otra jornada del mismo día
 * conserva su id y el PC no la duplica (H-06). Las visitas ya enviadas conservan el id con que viajaron.
 */
export const stableVisitId = (workerId: string, date: string, storeId: string, arrivedAt: string): string =>
  `visit-${stableHash(`${workerId}|${date}|${storeId}|${arrivedAt}`)}`;

/** Las tiendas que crea el trabajador llevan este prefijo. */
const NEW_STORE_PREFIX = 'store-';

const customerKey = (storeId: string): string =>
  storeId.startsWith(NEW_STORE_PREFIX) ? `local:${storeId}` : `TDA:${storeId}`;

/** Fecha y hora de Colombia (UTC-5, sin horario de verano). */
export function bogotaIso(value: string | Date): string {
  const time = new Date(value).getTime() - 5 * 3_600_000;
  return `${new Date(time).toISOString().slice(0, 19)}-05:00`;
}

export const bogotaDate = (value: string | Date): string => bogotaIso(value).slice(0, 10);

/** Hora del informe; si se registró otro día, se ubica al mediodía de la visita. */
const reportTime = (report: WorkerStoreReport): string =>
  bogotaDate(report.submitted_at) === report.report_date
    ? bogotaIso(report.submitted_at)
    : `${report.report_date}T12:00:00-05:00`;

export function toWorkdaySale({ sale, barcodes }: MobileSale, shiftId: string, visitId: string | null): WorkdaySale {
  const items = sale.items.map(item => ({
    barcode: barcodes[item.variant_id] || `SIN-CODIGO-${item.variant_id}`,
    name: sale.item_names.find(name => name.item_id === item.id)?.product_name ?? 'Producto',
    // Entera: `quantity` como siempre. Fraccionaria: `quantity: 0` y `quantity_milli` (ver fractionalWire.ts).
    ...wireQuantity(item),
    unit_price: item.unit_price,
    discount: item.discount,
    tax: item.tax,
    subtotal: netOfItem(item),
  }));
  // Mismo contrato que el administrador: subtotal bruto (antes de cualquier
  // descuento), descuento = por línea + general, total = subtotal − descuento.
  // El IVA va incluido en el total y lo calcula el administrador.
  const subtotal = sale.items.reduce((total, item) => total + grossOfItem(item), 0);
  const edit = sale.edit;
  return {
    id: `sale-${shiftId}-${sale.id}`,
    // Identidad estable para enlazar devoluciones y ediciones (el `id` lleva la hora del cierre).
    local_id: sale.id,
    invoice: `${shiftId.replace('shift-', '').toUpperCase()}-${sale.id}`,
    visit_id: visitId,
    customer_key: sale.store_id ? customerKey(sale.store_id) : null,
    created_at: bogotaIso(sale.created_at),
    observations: safeOptional(sale.notes?.trim() || sale.courtesy_reason?.trim() || null),
    status: sale.status,
    subtotal,
    discount: subtotal - sale.total,
    tax: sale.tax,
    total: sale.total,
    items,
    // `declared:false` solo cuando el vendedor no eligió el método; si no, el pago sale como siempre.
    payments: sale.payments.map(({ method, amount, declared }) =>
      declared === false ? { method, amount, declared: false } : { method, amount }),
    ...(edit ? { edit } : {}),
  };
}

/** El fiado de una venta, con la forma de `creditSales[]`; null si no hay fiado que informar. */
function toCreditSale(sale: SaleDetail, saleId: string, stores: RouteStore[]): CreditSaleExport | null {
  const credit = sale.credit;
  if (!credit || !(credit.amount > 0) || sale.status !== 'completed' || !sale.store_id) return null;
  const dueDate = credit.due_date?.trim();
  const note = credit.note?.trim();
  return {
    id: credit.id,
    saleId,
    storeId: customerKey(sale.store_id),
    storeName: safeText(stores.find(store => store.id === sale.store_id)?.name ?? 'Tienda'),
    date: bogotaDate(sale.created_at),
    ...(dueDate ? { dueDate } : {}),
    amount: credit.amount,
    ...(note ? { note: safeText(note) } : {}),
    ...(credit.on_delivery ? { onDelivery: true } : {}),
  };
}

/** Una edición guardada, con la forma de `saleEdits[]`. */
export function toExportSaleEdit(edit: SaleEditRecord): SaleEditExport {
  const note = edit.note?.trim();
  return {
    id: edit.id,
    localId: edit.saleId,
    baseRevision: edit.revision - 1,
    revision: edit.revision,
    editedAt: bogotaIso(edit.editedAt),
    reason: edit.reason,
    ...(note ? { note: safeText(note) } : {}),
    ...(edit.saleCreatedAt ? { saleCreatedAt: bogotaIso(edit.saleCreatedAt) } : {}),
    ...(edit.saleTotal !== undefined ? { saleTotal: edit.saleTotal } : {}),
    previous: edit.previous,
    sale: edit.current.sale,
    credit: edit.current.credit,
  };
}

/** Agrupa conservando el orden original dentro de cada grupo. */
function groupBy<T>(items: T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const name = key(item);
    const group = groups.get(name);
    if (group) group.push(item);
    else groups.set(name, [item]);
  }
  return groups;
}

/** Las coordenadas de la tienda, para que el PC dibuje el recorrido. */
function storeLocation(store: RouteStore | undefined) {
  const [latitude, longitude] = store?.coordinates ?? [];
  return Number.isFinite(latitude) && Number.isFinite(longitude) && (latitude !== 0 || longitude !== 0)
    ? { latitude: latitude!, longitude: longitude! }
    : null;
}

/** Ventas por jornada: un día más grande sale en varios lotes (R-14; el relé acepta ≈ 250 ventas de 6 líneas en 512 kB). */
export const MAX_SALES_PER_WORKDAY = 150;

/**
 * Parte las ventas de un día en lotes de ≤ `MAX_SALES_PER_WORKDAY`, de la más vieja a la más nueva. Con un solo lote no
 * reordena nada (el archivo sale igual que siempre). Siempre devuelve al menos un lote (puede ir vacío: jornada solo con visitas).
 */
export function splitSalesInBatches<T extends { sale: { id: number; created_at: string } }>(sales: T[], max = MAX_SALES_PER_WORKDAY): T[][] {
  if (sales.length <= max) return [sales];
  const ordered = [...sales].sort((a, b) => a.sale.created_at.localeCompare(b.sale.created_at) || a.sale.id - b.sale.id);
  const batches: T[][] = [];
  for (let from = 0; from < ordered.length; from += max) batches.push(ordered.slice(from, from + max));
  return batches;
}

/**
 * Arma una jornada por cada día con ventas o visitas pendientes (y más de una si el día pasa de 150 ventas),
 * en el formato que lee "Recepción de jornadas" del administrador.
 */
export function buildMobileWorkdays(
  {
    worker, sales: allSales, reports, stores, now, catalogSnapshotId, timings = [], returnReports: allReturns = [],
    deliveryResults = [], saleEdits: allEdits = [], creditPayments: allPayments = [], capabilities = NO_CAPABILITIES, baseId,
  }: WorkdayInput,
): WorkdayExport[] {
  // Lo que el PC no declara entender no viaja: se queda pendiente en el celular (nada se pierde).
  const byCredit = capabilities.fiados ? allSales : allSales.filter(item => !(item.sale.status === 'completed' && (item.sale.credit?.amount ?? 0) > 0));
  // Venta fraccionada: sin la capacidad `fractionalSales` del PC no viaja (un PC viejo la rechazaría). Se queda pendiente
  // en el celular, con su stock descontado, hasta que el PC la declare. Con la capacidad en false lo entero no cambia
  // (ninguna línea entera lleva `qty_milli`).
  const sales = capabilities.fractionalSales ? byCredit : byCredit.filter(item => !hasFractionalItems(item.sale.items));
  const heldCredits = new Set<string>();
  if (sales.length !== byCredit.length) {
    const kept = new Set(sales);
    for (const item of byCredit) if (!kept.has(item) && item.sale.credit) heldCredits.add(item.sale.credit.id);
  }
  const fractionalEdit = (edit: SaleEditRecord) => hasFractionalWire(edit.current?.sale?.items) || hasFractionalWire(edit.previous?.items);
  // Una edición fraccionaria retenida frena las posteriores de esa misma venta (las revisiones viajan en orden).
  const heldEditFrom = new Map<number, number>();
  if (!capabilities.fractionalSales) {
    for (const edit of allEdits) {
      if (fractionalEdit(edit)) heldEditFrom.set(edit.saleId, Math.min(heldEditFrom.get(edit.saleId) ?? Infinity, edit.revision));
    }
  }
  const saleEdits = capabilities.saleEdits ? allEdits.filter(edit => edit.revision < (heldEditFrom.get(edit.saleId) ?? Infinity)) : [];
  const returnReports = allReturns.filter(report =>
    (capabilities.regret || (kindOfReason(report.reason) !== 'regret' && report.kind !== 'regret'))
    && (capabilities.fractionalSales || !hasFractionalWire(report.items)));
  const stamp = bogotaIso(now).slice(0, 19).replace(/\D/g, '');
  // Se agrupa por día en una sola pasada: con ventas atrasadas, filtrar todas
  // las ventas una vez por día volvía lento el cierre.
  const salesByDate = groupBy(sales, item => bogotaDate(item.sale.created_at));
  const reportsByDate = groupBy(reports, report => report.report_date);
  const timingsByDate = groupBy(timings, timing => bogotaDate(timing.arrivedAt));
  const departuresByDate = groupBy(
    timings.filter(timing => timing.departedAt && !timing.sent),
    timing => bogotaDate(timing.arrivedAt),
  );
  const returnsByDate = groupBy(returnReports, report => report.reportDate);
  const deliveriesByDate = groupBy(deliveryResults, result => bogotaDate(result.at));
  const editsByDate = groupBy(saleEdits, edit => bogotaDate(edit.editedAt));
  // Un abono viaja en la jornada de su fiado si éste sale ahora (así nunca llega antes que el fiado);
  // si el fiado ya viajó, en la del día del abono.
  const creditDay = new Map<string, string>();
  for (const item of sales) {
    if (toCreditSale(item.sale, '', stores)) creditDay.set(item.sale.credit!.id, bogotaDate(item.sale.created_at));
  }
  const paymentsByDate = groupBy(
    capabilities.fiados ? allPayments.filter(payment => !heldCredits.has(payment.creditId)) : [],
    payment => creditDay.get(payment.creditId) ?? bogotaDate(payment.paidAt),
  );
  const dates = [...new Set([
    ...salesByDate.keys(), ...reportsByDate.keys(), ...departuresByDate.keys(), ...returnsByDate.keys(),
    ...deliveriesByDate.keys(), ...editsByDate.keys(), ...paymentsByDate.keys(),
  ])].sort();
  return dates.flatMap((date): WorkdayExport[] => {
    const baseShiftId = `shift-${worker.id}-${date.replace(/-/g, '')}-${stamp}`;
    const allDaySales = salesByDate.get(date) ?? [];
    // Un día grande se parte en lotes (R-14): cada uno es una jornada válida por sí sola. Con ≤ 150 ventas es una sola,
    // idéntica a la de siempre. Con varios lotes, del más viejo al más nuevo (así el orden de envío sigue al de venta).
    const chunks = splitSalesInBatches(allDaySales);
    const dayReports = reportsByDate.get(date) ?? [];
    const departures = departuresByDate.get(date) ?? [];
    const dayTimings = timingsByDate.get(date) ?? [];
    const dayReturns = returnsByDate.get(date) ?? [];
    const dayDeliveries = deliveriesByDate.get(date) ?? [];
    const dayEdits = editsByDate.get(date) ?? [];
    const dayPaymentsAll = paymentsByDate.get(date) ?? [];
    const events = [
      ...departures.map(timing => ({ storeId: timing.storeId as string | null, at: bogotaIso(timing.arrivedAt) })),
      ...allDaySales.map(item => ({ storeId: item.sale.store_id ?? null, at: bogotaIso(item.sale.created_at) })),
      ...dayReports.map(report => ({ storeId: report.store_id, at: reportTime(report) })),
    ].sort((a, b) => a.at.localeCompare(b.at));

    // Las visitas se arman con TODO el día: la misma llegada lleva el mismo id en cada lote (el PC no la duplica, H-06).
    const firstByStore = new Map<string, string>();
    for (const event of events) {
      if (event.storeId && !firstByStore.has(event.storeId)) firstByStore.set(event.storeId, event.at);
    }
    const dayVisits = [...firstByStore].map(([storeId, firstAt]) => {
      // La misma llegada en cada envío: así el PC sabe que es la misma visita.
      const own = dayTimings.filter(item => item.storeId === storeId);
      const timing = departures.find(item => item.storeId === storeId)
        ?? own.find(item => !item.departedAt) ?? own[own.length - 1];
      const arrivedAt = timing ? bogotaIso(timing.arrivedAt) : firstAt;
      const report = dayReports.find(item => item.store_id === storeId);
      const sold = allDaySales.some(item => item.sale.store_id === storeId && item.sale.status === 'completed');
      // Si hubo venta, ese es el resultado, aunque el informe dijera otra cosa.
      const outcome = sold ? 'invoiced' : report?.outcome ?? timing?.outcome ?? 'no_sale';
      return {
        storeId,
        visit: {
          id: stableVisitId(worker.id, date, storeId, arrivedAt),
          sequence: 0,
          planned_stop: null,
          customer_key: customerKey(storeId),
          customer_name: stores.find(store => store.id === storeId)?.name ?? null,
          arrived_at: arrivedAt,
          // Solo la que marcó el vendedor; no se inventa.
          departed_at: timing?.departedAt ? bogotaIso(timing.departedAt) : null,
          checkin_method: 'manual',
          location: storeLocation(stores.find(store => store.id === storeId)),
          outcome,
          no_sale_reason: outcome === 'no_sale' ? report?.no_sale_reason ?? timing?.noSaleReason ?? 'other' : null,
          notes: report?.notes.trim() || null,
        } as WorkdayVisit,
      };
    });

    // Cada abono viaja en el lote de su fiado (así nunca llega antes que el fiado); si el fiado ya viajó, en el último.
    const chunkOfCredit = new Map<string, number>();
    chunks.forEach((chunk, index) => {
      for (const item of chunk) if (toCreditSale(item.sale, '', stores)) chunkOfCredit.set(item.sale.credit!.id, index);
    });

    return chunks.map((daySales, chunkIndex): WorkdayExport => {
      const last = chunkIndex === chunks.length - 1;
      const shiftId = chunkIndex === 0 ? baseShiftId : `${baseShiftId}-p${chunkIndex + 1}`;
      // Todo lo que no es venta (informes, devoluciones, entregas, ediciones) viaja en el último lote: las ventas van antes.
      const chunkReports = last ? dayReports : [];
      const chunkDepartures = last ? departures : [];
      const chunkReturns = last ? dayReturns : [];
      const chunkDeliveries = last ? dayDeliveries : [];
      const chunkEdits = last ? dayEdits : [];
      // Un informe de devolución no es una visita ni una venta: solo ubica el día en la jornada.
      const returnTimes = chunkReturns.map(report =>
        bogotaDate(report.createdAt) === date ? bogotaIso(report.createdAt) : `${date}T12:00:00-05:00`);
      // Un resultado de entrega tampoco es una visita ni una venta: solo ubica el día.
      const deliveryTimes = chunkDeliveries.map(result => bogotaIso(result.at));
      // Una edición tampoco es una visita ni una venta: solo ubica el día.
      const editTimes = chunkEdits.map(edit => bogotaIso(edit.editedAt));
      // Máximo del contrato por jornada; el resto queda pendiente para el próximo envío.
      const dayPayments = dayPaymentsAll
        .filter(payment => (chunkOfCredit.get(payment.creditId) ?? chunks.length - 1) === chunkIndex)
        .slice(0, MAX_CREDIT_PAYMENTS_PER_WORKDAY);
      // Un abono tampoco es una visita ni una venta: solo ubica el día.
      const paymentTimes = dayPayments.map(payment => bogotaIso(payment.paidAt));
      const chunkEvents = [
        ...chunkDepartures.map(timing => ({ storeId: timing.storeId as string | null, at: bogotaIso(timing.arrivedAt) })),
        ...daySales.map(item => ({ storeId: item.sale.store_id ?? null, at: bogotaIso(item.sale.created_at) })),
        ...chunkReports.map(report => ({ storeId: report.store_id, at: reportTime(report) })),
      ].sort((a, b) => a.at.localeCompare(b.at));
      const chunkStores = new Set(chunkEvents.flatMap(event => event.storeId ?? []));
      const mine = dayVisits.filter(item => chunkStores.has(item.storeId));
      const visits = mine.map((item, index) => ({ ...item.visit, sequence: index + 1 }));
      const visitOf = new Map(mine.map((item, index) => [item.storeId, visits[index]]));

      const workdaySales = daySales.map(item =>
        toWorkdaySale(item, shiftId, visitOf.get(item.sale.store_id ?? '')?.id ?? null));

      const creditSales = daySales.flatMap((item, index) => {
        const credit = toCreditSale(item.sale, workdaySales[index].id, stores);
        return credit ? [credit] : [];
      });

      const customers: WorkdayCustomer[] = stores
        .filter(store => store.id.startsWith(NEW_STORE_PREFIX) && visitOf.has(store.id))
        .map(store => ({
          key: customerKey(store.id),
          registered_at: firstByStore.get(store.id)!,
          name: store.name,
          document_type: null,
          document_number: null,
          phone: store.phone ?? null,
          email: null,
          address: store.address,
          city: store.municipality || null,
          ...(store.contactName ? { contact_name: store.contactName } : {}),
          ...(store.neighborhood ? { neighborhood: store.neighborhood } : {}),
          ...(store.businessType ? { business_type: store.businessType } : {}),
          location: { latitude: store.coordinates[0], longitude: store.coordinates[1] },
          created_by_worker_id: worker.id,
        }));

      const completed = workdaySales.filter(sale => sale.status === 'completed');
      // El cierre debe ser posterior a la apertura, incluso con un solo registro.
      const ends = [...chunkEvents.map(event => event.at), ...returnTimes, ...deliveryTimes, ...editTimes, ...paymentTimes, ...visits.flatMap(visit => visit.departed_at ?? [])];
      const closedAt = bogotaIso(new Date(Math.max(...ends.map(end => Date.parse(end))) + 60_000));
      const openedAt = [...chunkEvents.map(event => event.at), ...returnTimes, ...deliveryTimes, ...editTimes, ...paymentTimes, ...visits.map(visit => visit.arrived_at)].sort()[0];

      return {
        schema_version: 1,
        export_id: `exp-${shiftId}`,
        exported_at: bogotaIso(now),
        source: { application: 'CashFlow-POS', device_id: `movil-${worker.id}` },
        worker: { id: worker.id, name: worker.name },
        route: null,
        shift: {
          id: shiftId,
          opened_at: openedAt,
          closed_at: closedAt,
          timezone: 'America/Bogota',
          start_location: null,
          end_location: null,
          breaks: [],
        },
        cash: null,
        customers_registered: customers,
        visits,
        sales: workdaySales,
        summary: {
          visits_count: visits.length,
          sales_count: completed.length,
          sales_total: completed.reduce((total, sale) => total + sale.total, 0),
        },
        // El PC revisa los precios contra esa lista y no contra la de hoy.
        ...(catalogSnapshotId ? { catalog_snapshot_id: catalogSnapshotId } : {}),
        // Campo aditivo y opcional: solo aparece si hay informes. Va dentro de lo que se firma.
        ...(chunkReturns.length > 0 ? {
          // `storeId` viaja como la llave de cliente de las ventas (`TDA:12`, `local:store-…`): así el PC comprueba que la
          // tienda del informe es la de la venta y deduce el cliente (M5, D-05). Antes viajaba el id pelado.
          returnReports: chunkReturns.map(report => toExportReport(
            { ...report, ...(report.storeId ? { storeId: customerKey(report.storeId) } : {}) },
            { attribution: capabilities.returnAttribution },
          )),
        } : {}),
        ...(chunkDeliveries.length > 0 ? { deliveryResults: chunkDeliveries.map(result => toExportDelivery(result, { partial: capabilities.deliveryDetail })) } : {}),
        // Aditivos y opcionales, dentro de lo que se firma: solo aparecen si hay fiados o ediciones.
        ...(creditSales.length > 0 ? { creditSales } : {}),
        ...(dayPayments.length > 0 ? { creditPayments: dayPayments.map(toExportCreditPayment) } : {}),
        ...(chunkEdits.length > 0 ? { saleEdits: chunkEdits.map(toExportSaleEdit) } : {}),
        // Dentro de lo que se firma; se omite si el PC nunca lo envió.
        ...(baseId ? { base_id: baseId } : {}),
      };
    });
  });
}

export interface InventorySnapshot {
  type: 'inventory_snapshot';
  schema_version: 1;
  /** Lo envían los PC desde la firma de jornadas; los anteriores no. */
  snapshot_id?: string;
  /** Identidad (UUID) de la base del PC; los PC anteriores no lo envían. */
  base_id?: string;
  /** Número monotónico que pone el PC en cada publicación; los PC anteriores no lo envían (H-08). */
  snapshot_seq?: number;
  /** Cuándo lo generó el PC (informativo). */
  generated_at?: string;
  generated_on: string;
  applied_shift_ids: string[];
  /**
   * H-09: AAAA-MM-DD (Bogotá). El PC solo lista las jornadas de los últimos 120 días en `applied_shift_ids`; toda jornada
   * recibida ANTES de esta fecha ya está aplicada. Falta en los PC anteriores (y si no es una fecha válida se ignora).
   */
  applied_before?: string;
  /** Jornadas recibidas con ventas fuera, y cuáles son. Los PC anteriores no lo envían. */
  partial_shift_ids?: string[];
  unapplied_sale_ids?: string[];
  products: CatalogEntry[];
  /** Decimales de la moneda del PC (0..2); ausente = 0 (COP). Con él el celular redondeará las fracciones igual que el PC. */
  currency_decimals?: number;
  /** Cuánto bajó cada fiado por fuera de este celular (devoluciones, abonos o anulaciones del PC). */
  credit_adjustments?: { credit_id: string; amount: number }[];
  /** Fiados abiertos de las tiendas de la ruta (de este celular o de otro). Los PC anteriores no lo envían. */
  carried_credits?: CarriedCredit[];
  /** Tiendas asignadas en el PC, de todos los vendedores. Los PC anteriores no lo envían. */
  route_stores?: SnapshotStore[];
  /** Tiendas creadas en un celular y el cliente del PC que son. Los PC anteriores no lo envían. */
  store_links?: { local_id: string; customer_id: number }[];
}

export interface CarriedCredit {
  credit_id: string;
  worker_id: string;
  customer_id: number;
  date: string;
  due_date: string | null;
  /** Lo que falta según el PC. */
  amount: number;
  /** Abonos ya incluidos en `amount`. */
  payment_ids: string[];
}

export interface SnapshotStore {
  customer_id: number;
  worker_id: string;
  name: string;
  address: string | null;
  notes?: string | null;
  phone?: string | null;
  latitude: number | null;
  longitude: number | null;
}

/** Valida el archivo que genera "Enviar inventario" en el administrador. */
export function parseInventorySnapshot(value: unknown): InventorySnapshot {
  const snapshot = value as Partial<InventorySnapshot> | null;
  if (snapshot?.type !== 'inventory_snapshot' || snapshot.schema_version !== 1) {
    throw new Error('Este archivo no es un inventario enviado por el administrador.');
  }
  if (typeof snapshot.generated_on !== 'string'
    || !Array.isArray(snapshot.applied_shift_ids)
    || !Array.isArray(snapshot.products)
    || !snapshot.products.every(item =>
      typeof item?.barcode === 'string' && typeof item.name === 'string' && Number.isSafeInteger(item.stock))
  ) {
    throw new Error('El inventario tiene datos incompletos o inválidos.');
  }
  // Presentaciones: se acepta el par base_barcode+units solo si es válido; si no, se descarta
  // el par (el producto sigue entrando como un producto normal).
  const products = snapshot.products.map(item => {
    const { base_barcode: base, units, fractional, stock_milli: stockMilli, ...rest } = item as CatalogEntry;
    const valid = typeof base === 'string' && base.trim() !== '' && base !== item.barcode
      && typeof units === 'number' && Number.isInteger(units) && units >= 2 && units <= 100000;
    if (valid) return { ...rest, base_barcode: base, units };
    // F-5 (aditivo): `fractional` solo vale como el entero 1 y `stock_milli` solo con él, entero seguro y a menos
    // de una unidad del `stock`; lo demás se descarta y el producto sigue entrando como entero (PC anterior).
    if (fractional !== 1) return rest;
    const exact = Number.isSafeInteger(stockMilli) && Math.abs((stockMilli as number) - item.stock * 1000) <= 1000;
    return { ...rest, fractional: 1 as const, ...(exact ? { stock_milli: stockMilli } : {}) };
  });
  // H-09 (aditivo): una marca de agua mal formada se descarta (como si el PC no la enviara) en vez de rechazar el inventario.
  const { applied_before: appliedBefore, currency_decimals: decimals, ...rest } = snapshot as InventorySnapshot;
  const currency = typeof decimals === 'number' && Number.isInteger(decimals) && decimals >= 0 && decimals <= 2
    ? { currency_decimals: decimals } : {};
  const watermark = typeof appliedBefore === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(appliedBefore)
    && !Number.isNaN(Date.parse(`${appliedBefore}T00:00:00Z`)) ? { applied_before: appliedBefore } : {};
  return { ...rest, ...watermark, ...currency, products } as InventorySnapshot;
}
