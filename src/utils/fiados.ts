import type { FiadoRow } from '../types/fiados';
import { municipioDeDireccion } from './municipios';

/** Antigüedad del saldo por días desde que se fió. */
export const AGING_BUCKETS = [
  { key: '0-7', label: '0–7 días', max: 7 },
  { key: '8-15', label: '8–15 días', max: 15 },
  { key: '16-30', label: '16–30 días', max: 30 },
  { key: '31-60', label: '31–60 días', max: 60 },
  { key: '60+', label: 'Más de 60 días', max: Infinity },
] as const;

export type AgingKey = (typeof AGING_BUCKETS)[number]['key'];

export const agingBucket = (daysOld: number): AgingKey =>
  (AGING_BUCKETS.find(bucket => daysOld <= bucket.max) ?? AGING_BUCKETS[AGING_BUCKETS.length - 1]).key;

export const hasBalance = (row: FiadoRow): boolean => row.status === 'open' || row.status === 'overdue';

export const STATUS_LABELS: Record<FiadoRow['status'], string> = {
  open: 'Al día',
  overdue: 'Vencido',
  paid: 'Saldado',
  voided: 'Anulado',
};

export const METHOD_LABELS = { cash: 'Efectivo', transfer: 'Transferencia', card: 'Tarjeta' } as const;

/** Nombre con el que se muestra al deudor: el cliente del PC o la tienda del celular. */
export const debtorName = (row: Pick<FiadoRow, 'customer_name' | 'store_name'>): string =>
  row.customer_name ?? row.store_name;

/** Municipio del cliente (sale de su dirección); «Sin municipio» si no se reconoce. */
export const NO_MUNICIPALITY = 'Sin municipio';
export const municipalityOf = (row: Pick<FiadoRow, 'customer_address'>, extras: readonly string[] = []): string =>
  municipioDeDireccion(row.customer_address, extras) ?? NO_MUNICIPALITY;

export interface FiadoTotals {
  balance: number;
  overdueBalance: number;
  overdueCount: number;
  openCount: number;
  debtors: number;
  collected: number;
  byAge: Record<AgingKey, number>;
}

export const summarize = (rows: FiadoRow[]): FiadoTotals => {
  const byAge: Record<AgingKey, number> = { '0-7': 0, '8-15': 0, '16-30': 0, '31-60': 0, '60+': 0 };
  const debtors = new Set<string>();
  let balance = 0;
  let overdueBalance = 0;
  let overdueCount = 0;
  let openCount = 0;
  let collected = 0;
  for (const row of rows) {
    if (row.status === 'voided') continue;
    collected += row.paid;
    if (!hasBalance(row)) continue;
    balance += row.balance;
    openCount += 1;
    byAge[agingBucket(row.days_old)] += row.balance;
    debtors.add(row.customer_id != null ? `c${row.customer_id}` : `s${row.store_name.toLowerCase()}`);
    if (row.status === 'overdue') {
      overdueBalance += row.balance;
      overdueCount += 1;
    }
  }
  return { balance, overdueBalance, overdueCount, openCount, debtors: debtors.size, collected, byAge };
};

export interface DebtorGroup {
  key: string;
  /** `null` si la tienda del celular aún no está vinculada a un cliente (no se le puede abonar por cliente). */
  customerId: number | null;
  name: string;
  municipality: string;
  balance: number;
  count: number;
  oldestDays: number;
  overdue: boolean;
}

/** Saldo por cliente (con saldo pendiente), de mayor a menor. */
export const groupByDebtor = (rows: FiadoRow[], extras: readonly string[] = []): DebtorGroup[] => {
  const groups = new Map<string, DebtorGroup>();
  for (const row of rows.filter(hasBalance)) {
    const key = row.customer_id != null ? `c${row.customer_id}` : `s${row.store_name.toLowerCase()}`;
    const group = groups.get(key) ?? {
      key,
      customerId: row.customer_id ?? null,
      name: debtorName(row),
      municipality: municipalityOf(row, extras),
      balance: 0,
      count: 0,
      oldestDays: 0,
      overdue: false,
    };
    group.balance += row.balance;
    group.count += 1;
    group.oldestDays = Math.max(group.oldestDays, row.days_old);
    group.overdue = group.overdue || row.status === 'overdue';
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => b.balance - a.balance || a.name.localeCompare(b.name, 'es'));
};

const csvCell = (value: string | number | null): string => {
  const text = value == null ? '' : String(value);
  // Evita que una celda se interprete como fórmula al abrir el CSV.
  const safe = /^[=+\-@]/.test(text) && Number.isNaN(Number(text)) ? `'${text}` : text;
  return /[",\n;]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export const fiadosToCsv = (rows: FiadoRow[], extras: readonly string[] = []): string => {
  const head = ['Cliente', 'Municipio', 'Trabajador', 'Fecha', 'Vence', 'Días', 'Total', 'Abonado', 'Devuelto', 'Saldo', 'Estado'];
  const lines = rows.map(row =>
    [
      debtorName(row),
      municipalityOf(row, extras),
      row.worker_name,
      row.credit_date,
      row.due_date,
      row.days_old,
      row.total / 100,
      row.paid / 100,
      (row.returned ?? 0) / 100,
      row.balance / 100,
      STATUS_LABELS[row.status],
    ]
      .map(csvCell)
      .join(','),
  );
  return [head.join(','), ...lines].join('\n');
};
