import { formatMoney } from './format';

/** Cuadre de caja de un turno, tal como lo guarda el PC (`list_workday_cash`). Importes en centésimas. */
export interface WorkdayCashRow {
  device_id: string;
  shift_id: string;
  worker_id: string | null;
  worker_name: string | null;
  /** Día del turno, `AAAA-MM-DD`. */
  workday: string;
  opening_amount: number;
  closing_expected: number;
  closing_counted: number;
  /** Contado − esperado: negativo = falta plata, positivo = sobra. */
  difference: number;
  notes: string | null;
}

export type CashState = 'short' | 'over' | 'exact';

export const cashState = (difference: number): CashState =>
  difference < 0 ? 'short' : difference > 0 ? 'over' : 'exact';

/** Frase para el dueño: «Faltan $X», «Sobran $X» o «Cuadra exacto». */
export function describeDifference(difference: number): string {
  if (difference < 0) return `Faltan ${formatMoney(-difference)}`;
  if (difference > 0) return `Sobran ${formatMoney(difference)}`;
  return 'Cuadra exacto';
}

export interface CashTotals {
  /** Turnos con caja registrada. */
  shifts: number;
  /** Turnos que no cuadran. */
  withDifference: number;
  /** Suma de los faltantes (positiva). */
  shortage: number;
  /** Suma de los sobrantes (positiva). */
  surplus: number;
  /** Suma de todas las diferencias: lo que falta (negativo) o sobra (positivo) en total. */
  net: number;
}

export function summarizeCash(rows: readonly WorkdayCashRow[]): CashTotals {
  const totals: CashTotals = { shifts: rows.length, withDifference: 0, shortage: 0, surplus: 0, net: 0 };
  for (const row of rows) {
    totals.net += row.difference;
    if (row.difference < 0) { totals.shortage += -row.difference; totals.withDifference += 1; }
    else if (row.difference > 0) { totals.surplus += row.difference; totals.withDifference += 1; }
  }
  return totals;
}

export interface WorkerCash extends CashTotals { workerId: string; name: string }

/** Totales por vendedor, ordenados de mayor faltante a menor. */
export function cashByWorker(rows: readonly WorkdayCashRow[]): WorkerCash[] {
  const groups = new Map<string, WorkdayCashRow[]>();
  for (const row of rows) {
    const key = row.worker_id ?? '';
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  return [...groups.entries()]
    .map(([workerId, items]) => ({
      workerId,
      name: items.find(item => item.worker_name)?.worker_name ?? 'Vendedor sin nombre',
      ...summarizeCash(items),
    }))
    .sort((a, b) => a.net - b.net || a.name.localeCompare(b.name, 'es'));
}

/** Aviso corto para encabezados y para el cierre de nómina; `null` si todo cuadra o no hay caja. */
export function cashNotice(rows: readonly WorkdayCashRow[]): string | null {
  const totals = summarizeCash(rows);
  if (totals.withDifference === 0) return null;
  const parts: string[] = [];
  if (totals.shortage > 0) parts.push(`faltan ${formatMoney(totals.shortage)}`);
  if (totals.surplus > 0) parts.push(`sobran ${formatMoney(totals.surplus)}`);
  const turns = totals.withDifference === 1 ? '1 turno no cuadra' : `${totals.withDifference} turnos no cuadran`;
  return `Caja: ${turns} (${parts.join(' y ')}).`;
}
