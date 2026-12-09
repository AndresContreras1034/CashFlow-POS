import type { CatalogEntry, WorkerProfile, WorkdayExport } from '../types/workforce';
import { MOCK_CATALOG, MOCK_INITIAL_WORKDAYS } from './mockWorkdays';
import { applyStockImpact, stockImpact, type ImportFile } from './workday';

/** Fecha fija de la demo, para que el cliente vea siempre el mismo escenario. */
export const DEMO_TODAY = '2026-12-09';

export interface Receipt { receivedOn: string; fileName: string }
export interface SyncState {
  /** Jornadas inyectadas en la demo (las de ejemplo no se guardan). */
  imported: WorkdayExport[];
  receipts: Record<string, Receipt>;
  /** Claves `trabajador|fecha` de días marcados como no laborados. */
  absences: string[];
}

export const EMPTY_SYNC_STATE: SyncState = { imported: [], receipts: {}, absences: [] };

export const workdayDate = (workday: WorkdayExport): string => workday.shift.opened_at.slice(0, 10);
export const dayKey = (workerId: string, date: string): string => `${workerId}|${date}`;

export function addDays(date: string, amount: number): string {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + amount);
  return value.toISOString().slice(0, 10);
}

const isSunday = (date: string): boolean => new Date(`${date}T12:00:00Z`).getUTCDay() === 0;

/** Copia una jornada de ejemplo a otra fecha, con identificadores propios. */
export function redateWorkday(source: WorkdayExport, date: string): WorkdayExport {
  const from = workdayDate(source);
  const compact = (value: string) => value.split('-').join('');
  const copy = JSON.parse(
    JSON.stringify(source).split(from).join(date).split(compact(from)).join(compact(date)),
  ) as WorkdayExport;
  const suffix = `${copy.worker.id}-${compact(date)}`;
  copy.export_id = `exp-${suffix}`;
  copy.shift.id = `shift-${suffix}`;
  copy.sales = copy.sales.map((sale, index) => ({
    ...sale,
    id: `sale-${suffix}-${index + 1}`,
    invoice: `${copy.worker.id.toUpperCase()}-${compact(date)}-${String(index + 1).padStart(3, '0')}`,
  }));
  return copy;
}

const SEED_DATES: Record<string, string[]> = {
  w1: ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-07'],
  w2: ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-05'],
};

/** Lleva los precios de ejemplo a valores creíbles en pesos. */
const PRICE_FACTOR = 100;

/** Ajusta precios y recorta las últimas visitas, para que no todos los días sean iguales. */
export function toDemoWorkday(source: WorkdayExport, skippedVisits: number): WorkdayExport {
  const visits = [...source.visits]
    .sort((a, b) => a.arrived_at.localeCompare(b.arrived_at))
    .slice(0, source.visits.length - skippedVisits);
  const visitIds = new Set(visits.map(visit => visit.id));
  const money = (value: number) => value * PRICE_FACTOR;
  const sales = source.sales
    .filter(sale => sale.visit_id === null || visitIds.has(sale.visit_id))
    .map(sale => ({
      ...sale,
      subtotal: money(sale.subtotal),
      discount: money(sale.discount),
      tax: money(sale.tax),
      total: money(sale.total),
      items: sale.items.map(item => ({
        ...item,
        unit_price: money(item.unit_price),
        discount: money(item.discount),
        tax: money(item.tax),
        subtotal: money(item.subtotal),
      })),
      payments: sale.payments.map(payment => ({ ...payment, amount: money(payment.amount) })),
    }));
  const completed = sales.filter(sale => sale.status === 'completed');
  const cashSales = completed.flatMap(sale => sale.payments)
    .filter(payment => payment.method === 'cash')
    .reduce((total, payment) => total + payment.amount, 0);
  let cash = source.cash;
  if (cash) {
    const opening = money(cash.opening_amount);
    const difference = money(cash.closing_counted - cash.closing_expected);
    cash = { ...cash, opening_amount: opening, closing_expected: opening + cashSales, closing_counted: opening + cashSales + difference };
  }
  return {
    ...source,
    visits,
    sales,
    cash,
    summary: {
      visits_count: visits.length,
      sales_count: completed.length,
      sales_total: completed.reduce((total, sale) => total + sale.total, 0),
    },
  };
}

const SKIPPED_VISITS = [3, 0, 5, 2, 4, 1, 6];

/** Historial de ejemplo con huecos a propósito, para mostrar los días pendientes. */
export const SEED_HISTORY: WorkdayExport[] = MOCK_INITIAL_WORKDAYS.flatMap((workday, workerIndex) => [
  toDemoWorkday(workday, 0),
  ...(SEED_DATES[workday.worker.id] ?? []).map((date, index) =>
    toDemoWorkday(redateWorkday(workday, date), SKIPPED_VISITS[(index + workerIndex * 3) % SKIPPED_VISITS.length])),
]);

/** Existencias de bodega acordes al volumen de ventas de la demo. */
export const DEMO_CATALOG: CatalogEntry[] = MOCK_CATALOG.map(item => ({ ...item, stock: item.stock * 10 + 600 }));

/** El inventario se recalcula desde las ventas, así el orden de llegada no importa. */
export const currentCatalog = (imported: WorkdayExport[]): CatalogEntry[] =>
  applyStockImpact(DEMO_CATALOG, stockImpact(imported, DEMO_CATALOG));

/** Permite que un solo archivo traiga varios días: una lista o `{ "workdays": [...] }`. */
export function expandBundles(files: ImportFile[]): ImportFile[] {
  return files.flatMap(file => {
    const raw = file.raw as { workdays?: unknown } | null | undefined;
    const list = Array.isArray(raw) ? raw : Array.isArray(raw?.workdays) ? raw.workdays : null;
    if (!list || list.length === 0) return [file];
    return list.map((item: unknown, index: number) => ({
      fileName: `${file.fileName} (${index + 1}/${list.length})`,
      raw: item,
    }));
  });
}

export type DayStatus = 'on_time' | 'late' | 'missing' | 'excused' | 'off' | 'today';
export interface DayCell { date: string; status: DayStatus; workdays: WorkdayExport[] }
export interface CoverageRow { worker: WorkerProfile; cells: DayCell[]; missing: string[] }

export function buildCoverage(
  workers: WorkerProfile[],
  workdays: WorkdayExport[],
  state: Pick<SyncState, 'receipts' | 'absences'>,
  today: string,
  length = 10,
): CoverageRow[] {
  const dates = Array.from({ length }, (_, index) => addDays(today, index - length + 1));
  return workers.map(worker => {
    const cells = dates.map((date): DayCell => {
      const own = workdays.filter(item => item.worker.id === worker.id && workdayDate(item) === date);
      let status: DayStatus;
      if (own.length > 0) {
        // Se considera tarde si llegó después del día siguiente a la jornada.
        const late = own.some(item => {
          const receipt = state.receipts[item.shift.id];
          return receipt !== undefined && receipt.receivedOn > addDays(date, 1);
        });
        status = late ? 'late' : 'on_time';
      } else if (state.absences.includes(dayKey(worker.id, date))) status = 'excused';
      else if (date === today) status = 'today';
      else status = isSunday(date) ? 'off' : 'missing';
      return { date, status, workdays: own };
    });
    return { worker, cells, missing: cells.filter(cell => cell.status === 'missing').map(cell => cell.date) };
  });
}

const STORAGE_KEY = 'cashflow-demo-workday-sync:v2';

export function loadSyncState(): SyncState {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as Partial<SyncState> | null;
    if (!stored || !Array.isArray(stored.imported) || !Array.isArray(stored.absences)) return EMPTY_SYNC_STATE;
    return { imported: stored.imported, absences: stored.absences, receipts: stored.receipts ?? {} };
  } catch {
    return EMPTY_SYNC_STATE;
  }
}

export function saveSyncState(state: SyncState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Sin almacenamiento disponible la demo sigue funcionando en memoria.
  }
}
