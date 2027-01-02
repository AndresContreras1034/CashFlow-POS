/**
 * Fiados del celular: saldo, estado y reglas del abono (puro, sin base de datos).
 * Un fiado nace de una venta con `credit` (ver `SaleDetail.credit`); sus abonos viven en `credit_payments`
 * y viajan en la jornada como `creditPayments` (contrato: docs/CONTRATO-DEVOLUCIONES-FIADO.md §1).
 * Los importes son los mismos enteros que usa el resto del celular para ventas y fiados.
 */
import { safeText } from './exportText';
import type { SaleDetail } from '../types';
import type { CreditPaymentExport } from '../types/workforce';
import { bogotaDate, bogotaIso, type CarriedCredit } from './mobileWorkday';

export const MAX_PAYMENT_NOTE = 300;
/** Tope del contrato: abonos por jornada. */
export const MAX_CREDIT_PAYMENTS_PER_WORKDAY = 500;

export interface CreditPaymentRecord {
  /** Id estable (UUID) que viaja al PC: reenviar el mismo abono no lo duplica. */
  id: string;
  /** Número local (autoincremental); no viaja. */
  localId?: number;
  creditId: string;
  saleId: number;
  workerId: string;
  amount: number;
  method: 'cash' | 'transfer';
  /** Momento del abono (ISO). */
  paidAt: string;
  note?: string;
  createdAt: string;
  sentExportId: string | null;
}

export type CreditStatus = 'al_dia' | 'vencido' | 'pagado';

export const CREDIT_STATUS_LABEL: Record<CreditStatus, string> = {
  al_dia: 'Al día', vencido: 'Vencido', pagado: 'Pagado',
};

export interface CreditRow {
  creditId: string;
  saleId: number;
  storeId: string | null;
  /** Día (Bogotá) de la venta que originó el fiado. */
  date: string;
  dueDate: string | null;
  amount: number;
  note: string | null;
  paid: number;
  /** Lo que el PC descontó por fuera de este celular (negativo si anuló un abono). */
  adjusted: number;
  /** amount − abonos − ajustes del PC, entre 0 y amount. */
  balance: number;
  status: CreditStatus;
  /** Días de atraso (solo vencido). */
  daysOverdue: number;
  /** El fiado ya viajó al PC (la venta se envió). */
  sent: boolean;
  payments: CreditPaymentRecord[];
}

const DAY_MS = 86_400_000;
const dayNumber = (day: string) => Date.parse(`${day}T00:00:00Z`) / DAY_MS;

export function creditStatus(balance: number, dueDate: string | null, today: string): CreditStatus {
  if (balance <= 0) return 'pagado';
  if (dueDate && dueDate < today) return 'vencido';
  return 'al_dia';
}

/** Saldo = monto del fiado − abonos (todos, enviados o no). Nunca baja de 0. */
export const creditBalance = (amount: number, payments: readonly Pick<CreditPaymentRecord, 'amount'>[]): number =>
  Math.max(0, amount - payments.reduce((sum, payment) => sum + payment.amount, 0));

/**
 * Fiados que este celular no vendió (celular nuevo o ruta heredada), según el último inventario del PC.
 * `localCreditIds`: los que ya salen de sus propias ventas.
 */
export function carriedRows(
  carried: readonly CarriedCredit[],
  payments: readonly CreditPaymentRecord[],
  today: string,
  localCreditIds: ReadonlySet<string>,
): CreditRow[] {
  return carried.filter(item => !localCreditIds.has(item.credit_id)).map(item => {
    const own = payments.filter(payment => payment.creditId === item.credit_id);
    // Lo que el PC ya aplicó viene descontado en `amount`.
    const pending = own.filter(payment => !item.payment_ids.includes(payment.id));
    const balance = creditBalance(item.amount, pending);
    const status = creditStatus(balance, item.due_date, today);
    return {
      creditId: item.credit_id,
      saleId: 0,
      storeId: String(item.customer_id),
      date: item.date,
      dueDate: item.due_date,
      amount: item.amount,
      note: 'De antes (registrado en el PC)',
      paid: pending.reduce((sum, payment) => sum + payment.amount, 0),
      adjusted: 0,
      balance,
      status,
      daysOverdue: status === 'vencido' && item.due_date ? dayNumber(today) - dayNumber(item.due_date) : 0,
      sent: true,
      payments: own,
    };
  });
}

/**
 * Arma las filas de fiados a partir de las ventas (completadas, con fiado) y los abonos.
 * `sentSaleIds`: ventas que ya viajaron. Ordena: con saldo primero (vencidos antes), luego pagados.
 */
export function buildCreditRows(
  sales: readonly SaleDetail[],
  payments: readonly CreditPaymentRecord[],
  today: string,
  sentSaleIds: ReadonlySet<number> = new Set(),
  adjustments: ReadonlyMap<string, number> = new Map(),
): CreditRow[] {
  const byCredit = new Map<string, CreditPaymentRecord[]>();
  for (const payment of payments) {
    const list = byCredit.get(payment.creditId);
    if (list) list.push(payment); else byCredit.set(payment.creditId, [payment]);
  }
  const rows: CreditRow[] = [];
  for (const sale of sales) {
    const credit = sale.credit;
    if (sale.status !== 'completed' || !credit || !(credit.amount > 0)) continue;
    const own = (byCredit.get(credit.id) ?? []).sort((a, b) => a.paidAt.localeCompare(b.paidAt) || a.createdAt.localeCompare(b.createdAt));
    const paid = credit.amount - creditBalance(credit.amount, own);
    const balance = Math.min(credit.amount, Math.max(0, creditBalance(credit.amount, own) - (adjustments.get(credit.id) ?? 0)));
    const dueDate = credit.due_date?.trim() || null;
    const status = creditStatus(balance, dueDate, today);
    rows.push({
      creditId: credit.id,
      saleId: sale.id,
      storeId: sale.store_id ?? null,
      date: bogotaDate(sale.created_at),
      dueDate,
      amount: credit.amount,
      note: credit.note?.trim() || null,
      paid,
      adjusted: credit.amount - paid - balance,
      balance,
      status,
      daysOverdue: status === 'vencido' ? Math.max(1, dayNumber(today) - dayNumber(dueDate!)) : 0,
      sent: sentSaleIds.has(sale.id),
      payments: own,
    });
  }
  return sortCreditRows(rows);
}

const STATUS_RANK: Record<CreditStatus, number> = { vencido: 0, al_dia: 1, pagado: 2 };

/** Con saldo primero (vencidos antes), luego pagados. */
export function sortCreditRows(rows: CreditRow[]): CreditRow[] {
  return rows.sort((a, b) =>
    STATUS_RANK[a.status] - STATUS_RANK[b.status]
    || (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999')
    || b.saleId - a.saleId);
}

export interface StoreCredits {
  storeId: string | null;
  balance: number;
  overdue: number;
  open: number;
  credits: CreditRow[];
}

/** Fiados agrupados por tienda; primero las que más deben. */
export function groupCreditsByStore(rows: readonly CreditRow[]): StoreCredits[] {
  const groups = new Map<string, StoreCredits>();
  for (const row of rows) {
    const key = row.storeId ?? '';
    let group = groups.get(key);
    if (!group) {
      group = { storeId: row.storeId, balance: 0, overdue: 0, open: 0, credits: [] };
      groups.set(key, group);
    }
    group.credits.push(row);
    group.balance += row.balance;
    if (row.status === 'vencido') group.overdue += row.balance;
    if (row.balance > 0) group.open += 1;
  }
  return [...groups.values()].sort((a, b) => b.balance - a.balance);
}

export interface CreditPaymentInput {
  /** Cómo pagó; sin dato, efectivo. */
  method?: 'cash' | 'transfer';
  creditId: string;
  amount: number;
  /** AAAA-MM-DD (hora de Bogotá). Por omisión, hoy. */
  date?: string;
  note?: string;
}

const VALID_DAY = /^\d{4}-\d{2}-\d{2}$/;
const isRealDay = (day: string) => VALID_DAY.test(day) && bogotaDate(`${day}T12:00:00-05:00`) === day;

/**
 * Error del vencimiento de un fiado, o null. El PC rechaza el fiado (y deja la venta sin su deuda) si la fecha
 * no es AAAA-MM-DD o vence antes de la venta (`fiados/import.rs`); aquí no se deja guardar así (M5, D-03).
 */
export function creditDueError(dueDate: string | null | undefined, saleDay: string): string | null {
  const due = dueDate?.trim();
  if (!due) return null;
  if (!isRealDay(due)) return 'La fecha de vencimiento del fiado no es válida.';
  if (due < saleDay) return 'El fiado no puede vencer antes de la fecha de la venta.';
  return null;
}

/** Texto del error de un abono, o null si es válido. `balance` = saldo actual del fiado. */
export function creditPaymentError(
  input: CreditPaymentInput, row: Pick<CreditRow, 'balance' | 'date'>, today: string,
): string | null {
  if (!Number.isSafeInteger(input.amount) || input.amount <= 0) return 'El abono debe ser un valor mayor que cero.';
  if (row.balance <= 0) return 'Este fiado ya está pagado.';
  if (input.amount > row.balance) return 'El abono no puede ser mayor que el saldo del fiado.';
  const day = input.date ?? today;
  if (!isRealDay(day)) return 'La fecha del abono no es válida.';
  if (day > today) return 'La fecha del abono no puede ser futura.';
  if (day < row.date) return 'El abono no puede ser anterior al fiado.';
  if ((input.note?.trim().length ?? 0) > MAX_PAYMENT_NOTE) return `La nota no puede pasar de ${MAX_PAYMENT_NOTE} caracteres.`;
  return null;
}

/** Momento del abono: hoy = ahora; otro día = mediodía de Bogotá de esa fecha. */
export function paidAtFor(day: string | undefined, now: Date): string {
  const today = bogotaDate(now);
  return !day || day === today ? bogotaIso(now) : `${day}T12:00:00-05:00`;
}

/** Un abono guardado, con la forma exacta de `creditPayments[]` del contrato. */
export function toExportCreditPayment(payment: CreditPaymentRecord): CreditPaymentExport {
  const note = payment.note?.trim();
  return {
    id: payment.id,
    creditId: payment.creditId,
    amount: payment.amount,
    method: payment.method,
    paidAt: bogotaIso(payment.paidAt),
    ...(note ? { note: safeText(note) } : {}),
  };
}
