/** Lo que el vendedor lleva hoy, para que el PC lo vea sin esperar al cierre de la jornada. */
import type { SaleDetail } from '../types';
import type { RouteStore } from './routeStores';
import type { WorkerStoreReport } from './workerStoreReports';

/** Fecha de Colombia (UTC-5) de un instante. */
export const colombiaDay = (time: number | string): string =>
  new Date(new Date(time).getTime() - 5 * 3_600_000).toISOString().slice(0, 10);

export function buildLiveDay(
  workerId: string, sales: SaleDetail[], reports: WorkerStoreReport[], stores: RouteStore[], now = new Date(),
) {
  const day = colombiaDay(now.getTime());
  const storeName = (id: string | null | undefined) => stores.find(store => store.id === id)?.name ?? '';
  return {
    format: 'cashflow-live',
    worker_id: workerId,
    day,
    generated_at: now.toISOString(),
    sales: sales
      .filter(sale => sale.status === 'completed' && colombiaDay(sale.created_at) === day)
      .map(sale => ({
        at: sale.created_at,
        store: storeName(sale.store_id),
        total: sale.total,
        items: sale.items.reduce((sum, item) => sum + item.quantity, 0),
      })),
    visits: reports
      .filter(report => report.report_date === day)
      .map(report => ({ at: report.submitted_at, store: storeName(report.store_id), outcome: report.outcome })),
  };
}
