/**
 * QOE-02: la deuda de UN negocio (fiados locales abiertos) y el abono «a la tienda».
 * Puro y sin base de datos: usa las filas de `utils/credits.ts` y reutiliza el registro de abonos
 * de Fiados (`registerCreditPayment`) por medio de `StoreDebtDeps`, sin duplicar su validación.
 * Los importes son enteros en centésimas, igual que el resto del celular.
 */
import { formatMoney } from './format';
import type { CreditPaymentInput, CreditRow } from './credits';

export interface StoreDebt {
  storeId: string;
  /** Suma de saldos abiertos. */
  balance: number;
  /** Parte del saldo ya vencida. */
  overdueBalance: number;
  /** Días de atraso del fiado más vencido (0 si ninguno venció). */
  maxDaysOverdue: number;
  openCount: number;
  /** Fiados con saldo, del MÁS VIEJO al más nuevo (el abono se reparte en este orden). */
  open: CreditRow[];
}

/** Más viejo primero: día de la venta, luego número de venta (estable). */
const oldestFirst = (a: CreditRow, b: CreditRow) => a.date.localeCompare(b.date) || a.saleId - b.saleId;

/** Deuda abierta por negocio. Los pagados y los fiados sin tienda no cuentan. */
export function debtByStore(rows: readonly CreditRow[]): Map<string, StoreDebt> {
  const result = new Map<string, StoreDebt>();
  for (const row of rows) {
    if (!row.storeId || row.balance <= 0) continue;
    let debt = result.get(row.storeId);
    if (!debt) {
      debt = { storeId: row.storeId, balance: 0, overdueBalance: 0, maxDaysOverdue: 0, openCount: 0, open: [] };
      result.set(row.storeId, debt);
    }
    debt.balance += row.balance;
    debt.openCount += 1;
    debt.open.push(row);
    if (row.status === 'vencido') {
      debt.overdueBalance += row.balance;
      debt.maxDaysOverdue = Math.max(debt.maxDaysOverdue, row.daysOverdue);
    }
  }
  for (const debt of result.values()) debt.open.sort(oldestFirst);
  return result;
}

/** «Debe $240.000 · vencido 9 d» (sin la segunda parte si nada venció). */
export function debtChipText(debt: Pick<StoreDebt, 'balance' | 'maxDaysOverdue'>): string {
  const base = `Debe ${formatMoney(debt.balance)}`;
  return debt.maxDaysOverdue > 0 ? `${base} · vencido ${debt.maxDaysOverdue} d` : base;
}

export interface AbonoPart { creditId: string; amount: number }

/**
 * Reparte un abono entre los fiados abiertos, del más viejo al más nuevo: cada fiado se cubre hasta su saldo
 * y el resto pasa al siguiente. Lanza si el monto no es entero > 0 o supera lo adeudado (nunca se abona de más).
 */
export function planStoreAbono(open: readonly CreditRow[], amount: number): AbonoPart[] {
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error('El abono debe ser un valor mayor que cero.');
  const sorted = open.filter(row => row.balance > 0).sort(oldestFirst);
  const total = sorted.reduce((sum, row) => sum + row.balance, 0);
  if (total <= 0) throw new Error('Este negocio no tiene fiados con saldo.');
  if (amount > total) throw new Error(`El abono no puede ser mayor que lo que debe el negocio (${formatMoney(total)}).`);
  const parts: AbonoPart[] = [];
  let left = amount;
  for (const row of sorted) {
    if (left <= 0) break;
    const part = Math.min(left, row.balance);
    parts.push({ creditId: row.creditId, amount: part });
    left -= part;
  }
  return parts;
}

export interface StoreDebtDeps {
  listCredits: () => Promise<CreditRow[]>;
  /** Es `registerCreditPayment` de Fiados: valida saldo, fecha y capacidad `fiados`. */
  registerPayment: (input: CreditPaymentInput) => Promise<unknown>;
}

export interface StoreAbonoResult { applied: AbonoPart[]; total: number }

const inFlight = new Map<string, Promise<StoreAbonoResult>>();

/**
 * Abona a un negocio. Siempre planifica con los saldos ACTUALES (se vuelven a leer) y registra de a un fiado:
 * - un abono nunca supera lo adeudado (si ya no alcanza, falla antes de guardar nada);
 * - idempotente ante doble toque: la misma orden en curso (negocio+monto+fecha+nota) reutiliza la que corre;
 * - si un pago intermedio falla, lo ya guardado queda (cada abono es válido por sí solo) y el error lo dice;
 *   reintentar con el saldo que queda no repite lo ya registrado.
 */
export function payStoreDebt(
  deps: StoreDebtDeps,
  input: { storeId: string; amount: number; date?: string; note?: string; method?: 'cash' | 'transfer' },
): Promise<StoreAbonoResult> {
  const key = JSON.stringify([input.storeId, input.amount, input.date ?? '', input.note ?? '']);
  const running = inFlight.get(key);
  if (running) return running;
  const task = (async (): Promise<StoreAbonoResult> => {
    const debt = debtByStore(await deps.listCredits()).get(input.storeId);
    if (!debt) throw new Error('Este negocio no tiene fiados con saldo.');
    const parts = planStoreAbono(debt.open, input.amount);
    const applied: AbonoPart[] = [];
    for (const part of parts) {
      try {
        await deps.registerPayment({ creditId: part.creditId, amount: part.amount, date: input.date, note: input.note, method: input.method });
      } catch (cause) {
        const reason = cause instanceof Error ? cause.message : String(cause);
        if (applied.length === 0) throw new Error(reason);
        const done = applied.reduce((sum, item) => sum + item.amount, 0);
        throw new Error(`Se registró ${formatMoney(done)} de ${formatMoney(input.amount)}; falló el resto: ${reason}`);
      }
      applied.push(part);
    }
    return { applied, total: input.amount };
  })().finally(() => { inFlight.delete(key); });
  inFlight.set(key, task);
  return task;
}

/** Fila resumen para reutilizar el formulario de abono de Fiados con el saldo de todo el negocio. */
export function debtAsCreditRow(debt: StoreDebt): CreditRow {
  const newest = debt.open.reduce((max, row) => (row.date > max ? row.date : max), '');
  return {
    creditId: `store:${debt.storeId}`,
    saleId: 0,
    storeId: debt.storeId,
    // Fecha mínima del abono = la del fiado más nuevo: así ninguna parte queda «anterior al fiado».
    date: newest,
    dueDate: null,
    amount: debt.balance,
    note: null,
    paid: 0,
    adjusted: 0,
    balance: debt.balance,
    status: debt.overdueBalance > 0 ? 'vencido' : 'al_dia',
    daysOverdue: debt.maxDaysOverdue,
    sent: true,
    payments: [],
  };
}
