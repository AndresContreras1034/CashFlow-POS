import type { WorkerProfile, WorkdayExport } from '../types/workforce';
import type { MockStore } from './mockStores';
import { addDays, buildCoverage, DEMO_TODAY, workdayDate, type SyncState } from './workdaySync';

export interface DayTotal {
  date: string;
  total: number;
  workdays: number;
  /** Trabajadores cuya jornada de ese día aún no llega: el total es parcial. */
  missing: WorkerProfile[];
}

const completedTotal = (workdays: WorkdayExport[]): number => workdays
  .flatMap(workday => workday.sales)
  .filter(sale => sale.status === 'completed')
  .reduce((total, sale) => total + sale.total, 0);

/** Últimos días cerrados (sin contar hoy), del más antiguo al más reciente. */
export function dailyTotals(
  workers: WorkerProfile[],
  workdays: WorkdayExport[],
  state: Pick<SyncState, 'receipts' | 'absences'>,
  length = 10,
): DayTotal[] {
  const rows = buildCoverage(workers, workdays, state, DEMO_TODAY, length + 1);
  const ids = new Set(workers.map(worker => worker.id));
  return Array.from({ length }, (_, index) => {
    const date = addDays(DEMO_TODAY, index - length);
    const own = workdays.filter(item => workdayDate(item) === date && ids.has(item.worker.id));
    return {
      date,
      total: completedTotal(own),
      workdays: own.length,
      missing: rows.filter(row => row.missing.includes(date)).map(row => row.worker),
    };
  });
}

export interface StoreVisit {
  date: string;
  arrivedAt: string;
  workerName: string;
  bought: boolean;
  total: number;
  outcome: string;
}

const normalize = (value: string): string =>
  value.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

/** Los JSON identifican la tienda por nombre; a veces incluyen municipio y dirección. */
const storeAliases = (store: MockStore): string[] => [
  store.name,
  `${store.name} ${store.municipality}`,
  `${store.name} ${store.municipality} ${store.address}`,
].map(normalize);

const OUTCOME_TEXT: Record<string, string> = {
  invoiced: 'Compró',
  closed: 'Estaba cerrada',
  no_sale: 'No compró',
  not_found: 'No la encontraron',
  rescheduled: 'Pidió volver',
};

export function lastVisitByStore(stores: MockStore[], workdays: WorkdayExport[]): Map<string, StoreVisit> {
  const byAlias = new Map<string, string>();
  // El nombre completo gana: "Ara" a secas es ambiguo entre varias sucursales.
  for (let level = 0; level < 3; level++) {
    stores.forEach(store => byAlias.set(storeAliases(store)[level], store.id));
  }
  const result = new Map<string, StoreVisit>();
  for (const workday of workdays) {
    for (const visit of workday.visits) {
      const storeId = visit.customer_name ? byAlias.get(normalize(visit.customer_name)) : undefined;
      if (!storeId) continue;
      const previous = result.get(storeId);
      if (previous && previous.arrivedAt >= visit.arrived_at) continue;
      const total = workday.sales
        .filter(sale => sale.visit_id === visit.id && sale.status === 'completed')
        .reduce((sum, sale) => sum + sale.total, 0);
      result.set(storeId, {
        date: workdayDate(workday),
        arrivedAt: visit.arrived_at,
        workerName: workday.worker.name,
        bought: total > 0,
        total,
        outcome: OUTCOME_TEXT[visit.outcome] ?? visit.outcome,
      });
    }
  }
  return result;
}
