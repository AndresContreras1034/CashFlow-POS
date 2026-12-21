import type { SaleDetail } from '../types';
import type {
  CatalogEntry, WorkdayCustomer, WorkdayExport, WorkdaySale, WorkdayVisit, WorkerProfile,
} from '../types/workforce';
import type { RouteStore } from './routeStores';
import type { WorkerStoreReport } from './workerStoreReports';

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
  /** `snapshot_id` del último inventario cargado, si lo trae. */
  catalogSnapshotId?: string;
}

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

function toWorkdaySale({ sale, barcodes }: MobileSale, shiftId: string, visitId: string | null): WorkdaySale {
  const items = sale.items.map(item => ({
    barcode: barcodes[item.variant_id] || `SIN-CODIGO-${item.variant_id}`,
    name: sale.item_names.find(name => name.item_id === item.id)?.product_name ?? 'Producto',
    quantity: item.quantity,
    unit_price: item.unit_price,
    discount: item.discount,
    tax: item.tax,
    subtotal: item.quantity * item.unit_price - item.discount,
  }));
  // Mismo contrato que el administrador: subtotal bruto (antes de cualquier
  // descuento), descuento = por línea + general, total = subtotal − descuento.
  // El IVA va incluido en el total y lo calcula el administrador.
  const subtotal = items.reduce((total, item) => total + item.quantity * item.unit_price, 0);
  return {
    id: `sale-${shiftId}-${sale.id}`,
    invoice: `${shiftId.replace('shift-', '').toUpperCase()}-${sale.id}`,
    visit_id: visitId,
    customer_key: sale.store_id ? customerKey(sale.store_id) : null,
    created_at: bogotaIso(sale.created_at),
    observations: sale.notes?.trim() || sale.courtesy_reason?.trim() || null,
    status: sale.status,
    subtotal,
    discount: subtotal - sale.total,
    tax: sale.tax,
    total: sale.total,
    items,
    payments: sale.payments.map(({ method, amount }) => ({ method, amount })),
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
  return Number.isFinite(latitude) && Number.isFinite(longitude)
    ? { latitude: latitude!, longitude: longitude! }
    : null;
}

/**
 * Arma una jornada por cada día con ventas o visitas pendientes,
 * en el formato que lee "Recepción de jornadas" del administrador.
 */
export function buildMobileWorkdays(
  { worker, sales, reports, stores, now, catalogSnapshotId }: WorkdayInput,
): WorkdayExport[] {
  const stamp = bogotaIso(now).slice(0, 19).replace(/\D/g, '');
  // Se agrupa por día en una sola pasada: con ventas atrasadas, filtrar todas
  // las ventas una vez por día volvía lento el cierre.
  const salesByDate = groupBy(sales, item => bogotaDate(item.sale.created_at));
  const reportsByDate = groupBy(reports, report => report.report_date);
  const dates = [...new Set([...salesByDate.keys(), ...reportsByDate.keys()])].sort();

  return dates.map((date): WorkdayExport => {
    const shiftId = `shift-${worker.id}-${date.replace(/-/g, '')}-${stamp}`;
    const daySales = salesByDate.get(date) ?? [];
    const dayReports = reportsByDate.get(date) ?? [];
    const events = [
      ...daySales.map(item => ({ storeId: item.sale.store_id ?? null, at: bogotaIso(item.sale.created_at) })),
      ...dayReports.map(report => ({ storeId: report.store_id, at: reportTime(report) })),
    ].sort((a, b) => a.at.localeCompare(b.at));

    const firstByStore = new Map<string, string>();
    for (const event of events) {
      if (event.storeId && !firstByStore.has(event.storeId)) firstByStore.set(event.storeId, event.at);
    }

    const visits: WorkdayVisit[] = [...firstByStore].map(([storeId, arrivedAt], index) => {
      const report = dayReports.find(item => item.store_id === storeId);
      const sold = daySales.some(item => item.sale.store_id === storeId && item.sale.status === 'completed');
      // Si hubo venta, ese es el resultado, aunque el informe dijera otra cosa.
      const outcome = sold ? 'invoiced' : report?.outcome ?? 'no_sale';
      return {
        id: `visit-${shiftId}-${index + 1}`,
        sequence: index + 1,
        planned_stop: null,
        customer_key: customerKey(storeId),
        customer_name: stores.find(store => store.id === storeId)?.name ?? null,
        arrived_at: arrivedAt,
        // El celular todavía no registra la salida; no se inventa.
        departed_at: null,
        checkin_method: 'manual',
        location: storeLocation(stores.find(store => store.id === storeId)),
        outcome,
        no_sale_reason: outcome === 'no_sale' ? report?.no_sale_reason ?? 'other' : null,
        notes: report?.notes.trim() || null,
      };
    });

    const storeOrder = [...firstByStore.keys()];
    const workdaySales = daySales.map(item => {
      const index = storeOrder.indexOf(item.sale.store_id ?? '');
      return toWorkdaySale(item, shiftId, index >= 0 ? visits[index].id : null);
    });

    const customers: WorkdayCustomer[] = stores
      .filter(store => store.id.startsWith(NEW_STORE_PREFIX) && firstByStore.has(store.id))
      .map(store => ({
        key: customerKey(store.id),
        registered_at: firstByStore.get(store.id)!,
        name: store.name,
        document_type: null,
        document_number: null,
        phone: store.phone ?? null,
        email: null,
        address: store.address,
        city: store.municipality,
        location: { latitude: store.coordinates[0], longitude: store.coordinates[1] },
        created_by_worker_id: worker.id,
      }));

    const completed = workdaySales.filter(sale => sale.status === 'completed');
    // El cierre debe ser posterior a la apertura, incluso con un solo registro.
    const closedAt = bogotaIso(new Date(Date.parse(events[events.length - 1].at) + 60_000));

    return {
      schema_version: 1,
      export_id: `exp-${shiftId}`,
      exported_at: bogotaIso(now),
      source: { application: 'CashFlow-POS', device_id: `movil-${worker.id}` },
      worker: { id: worker.id, name: worker.name },
      route: null,
      shift: {
        id: shiftId,
        opened_at: events[0].at,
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
    };
  });
}

export interface InventorySnapshot {
  type: 'inventory_snapshot';
  schema_version: 1;
  /** Lo envían los PC desde la firma de jornadas; los anteriores no. */
  snapshot_id?: string;
  generated_on: string;
  applied_shift_ids: string[];
  /** Jornadas recibidas con ventas fuera, y cuáles son. Los PC anteriores no lo envían. */
  partial_shift_ids?: string[];
  unapplied_sale_ids?: string[];
  products: CatalogEntry[];
  /** Tiendas asignadas en el PC, de todos los vendedores. Los PC anteriores no lo envían. */
  route_stores?: SnapshotStore[];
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
  return snapshot as InventorySnapshot;
}
