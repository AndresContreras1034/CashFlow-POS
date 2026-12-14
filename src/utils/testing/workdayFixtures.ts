import { validateWorkday } from '../workday';
import { workdayDate } from '../workdaySync';
import lauraDec6Json from './data/jornada-laura.json';
import andresDec6Json from './data/jornada-andres.json';
import type { CatalogEntry, WorkerProfile, WorkdayExport } from '../../types/workforce';

export const MOCK_CATALOG: CatalogEntry[] = [
  { barcode: '7700000000012', name: 'Dolex 500 mg x 10', stock: 40 },
  { barcode: '7700000000029', name: 'Pony Malta lata 330 ml', stock: 25 },
  { barcode: '7700000000036', name: 'Bon Bon Bum fresa', stock: 60 },
  { barcode: '7700000000043', name: 'Gomitas Trululu 80 g', stock: 10 },
  { barcode: '7700000000050', name: 'Papas Margarita 105 g', stock: 8 },
  { barcode: '7700000000067', name: 'De Todito 45 g', stock: 30 },
];

function requireMockWorkday(raw: unknown): WorkdayExport {
  const result = validateWorkday(raw);
  if (!result.workday) {
    throw new Error(`Jornada mock inválida: ${result.errors.join('; ')}`);
  }
  return result.workday;
}

export const MOCK_INITIAL_WORKDAYS: WorkdayExport[] = [
  requireMockWorkday(lauraDec6Json),
  requireMockWorkday(andresDec6Json),
];

export const MOCK_WORKER_PROFILES: WorkerProfile[] = [
  { id: 'w1', name: 'Andrés Rojas', role: 'Vendedor de ruta' },
  { id: 'w2', name: 'Laura Méndez', role: 'Vendedora de ruta' },
];

export const FIXTURE_TODAY = '2026-12-09';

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
