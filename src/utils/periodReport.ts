/**
 * Resumen de Informes por período (Hoy / Semana / Mes). Solo agrupa lo que ya existe:
 * los totales de venta son la suma de `sale.total` (igual que `salesByDayStore`) y los pagos
 * se nombran con `paymentLines`, la misma regla del historial.
 */
import type { SaleDetail } from '../types';
import type { ReturnReportRecord } from './returnReports';
import { paymentLines } from './saleCollection';
import { addDays, weekStart } from './weekReport';
import { colombiaDay } from './liveDay';

export type PeriodKey = 'hoy' | 'semana' | 'mes';
export const PERIODS: readonly { key: PeriodKey; label: string }[] = [
  { key: 'hoy', label: 'Hoy' },
  { key: 'semana', label: 'Semana' },
  { key: 'mes', label: 'Mes' },
];

export const parsePeriod = (value: string | null | undefined): PeriodKey =>
  PERIODS.find(period => period.key === value)?.key ?? 'hoy';

/** Rango en días de Colombia: hoy; lunes→hoy; día 1→hoy. */
export function periodRange(period: PeriodKey, today: string): { from: string; to: string } {
  if (period === 'hoy') return { from: today, to: today };
  if (period === 'semana') return { from: weekStart(today), to: today };
  return { from: `${today.slice(0, 8)}01`, to: today };
}

export interface ProductLine { name: string; quantity: number; total: number }
export interface StoreLine { storeId: string | null; name: string; sales: number; total: number; credit: number }
export interface CreditLine { saleId: number; storeName: string; amount: number; dueDate: string | null }
export interface ReturnLine { name: string; quantity: number }
export interface MethodLine { label: string; amount: number }

export interface PeriodSummary {
  sales: number;
  total: number;
  /** Parte fiada de las ventas completadas del período. */
  credit: number;
  /** Parte pagada: total − fiado en ventas nuevas; suma de pagos en las viejas. */
  collected: number;
  returnReports: number;
  returnUnits: number;
  products: ProductLine[];
  stores: StoreLine[];
  credits: CreditLine[];
  returns: ReturnLine[];
  /** «Pagado», «Fiado» y, solo si hay ventas viejas con método, «Efectivo», «Transferencia»… */
  methods: MethodLine[];
  hasLegacyMethods: boolean;
}

const UNKNOWN_STORE = 'Sin tienda';

export function summarizePeriod(
  sales: SaleDetail[],
  returns: ReturnReportRecord[],
  storeNames: (id: string) => string | undefined,
  range: { from: string; to: string },
): PeriodSummary {
  const done = sales.filter(sale => sale.status === 'completed');
  const products = new Map<string, ProductLine>();
  const stores = new Map<string, StoreLine>();
  const methods = new Map<string, number>();
  const credits: CreditLine[] = [];
  let total = 0;
  let credit = 0;
  let collected = 0;
  let hasLegacyMethods = false;

  for (const sale of done) {
    const fiado = sale.credit?.amount ?? 0;
    const paid = sale.paid_amount ?? sale.payments.reduce((sum, payment) => sum + payment.amount, 0);
    total += sale.total;
    credit += fiado;
    collected += paid;

    for (const item of sale.items) {
      const name = sale.item_names.find(entry => entry.item_id === item.id)?.product_name ?? 'Producto';
      const line = products.get(name) ?? { name, quantity: 0, total: 0 };
      line.quantity += item.quantity;
      line.total += item.subtotal;
      products.set(name, line);
    }

    const key = sale.store_id ?? '';
    const storeName = (sale.store_id && storeNames(sale.store_id)) || UNKNOWN_STORE;
    const store = stores.get(key) ?? { storeId: sale.store_id ?? null, name: storeName, sales: 0, total: 0, credit: 0 };
    store.sales += 1;
    store.total += sale.total;
    store.credit += fiado;
    stores.set(key, store);

    if (fiado > 0) credits.push({ saleId: sale.id, storeName, amount: fiado, dueDate: sale.credit?.due_date ?? null });
    if (sale.payments.some(payment => payment.declared !== false)) hasLegacyMethods = true;
    for (const line of paymentLines(sale)) methods.set(line.label, (methods.get(line.label) ?? 0) + line.amount);
  }

  const inRange = returns.filter(report => report.reportDate >= range.from && report.reportDate <= range.to);
  const returnProducts = new Map<string, number>();
  let returnUnits = 0;
  for (const report of inRange) {
    for (const item of report.items) {
      returnUnits += item.quantity;
      returnProducts.set(item.name, (returnProducts.get(item.name) ?? 0) + item.quantity);
    }
  }

  const byTotal = <T extends { total: number }>(a: T, b: T) => b.total - a.total;
  // «Pagado» y «Fiado» primero; los métodos viejos después y solo si existen.
  const methodOrder = (label: string) => (label === 'Pagado' ? 0 : label === 'Fiado' ? 1 : 2);
  return {
    sales: done.length,
    total,
    credit,
    collected,
    returnReports: inRange.length,
    returnUnits,
    products: [...products.values()].sort(byTotal),
    stores: [...stores.values()].sort(byTotal),
    credits: credits.sort((a, b) => b.amount - a.amount),
    returns: [...returnProducts].map(([name, quantity]) => ({ name, quantity })).sort((a, b) => b.quantity - a.quantity),
    methods: [...methods].map(([label, amount]) => ({ label, amount }))
      .sort((a, b) => methodOrder(a.label) - methodOrder(b.label) || b.amount - a.amount),
    hasLegacyMethods,
  };
}

export const periodToday = (now = Date.now()) => colombiaDay(now);
export { addDays };
