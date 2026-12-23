/**
 * Aviso «Tu ruta cambió»: compara las tiendas de la agenda anterior con las de la nueva y, de las que
 * salieron, dice en cuáles hay fiado abierto (para cobrarlas). Puro: usa datos locales ya existentes
 * (la agenda guardada y las deudas de `storeDebt`), sin base de datos.
 */
import type { Agenda } from './agenda';
import { formatMoney } from './format';
import type { StoreDebt } from './storeDebt';

export const ROUTE_BASELINE_KEY = 'cashflow.route.baseline:v1';
export const ROUTE_PENDING_KEY = 'cashflow.route.pending:v1';

/** Tiendas de TODAS las visitas de la agenda (cualquier día de la semana), sin repetir y ordenadas. */
export function agendaStoreIds(agenda: Agenda | null | undefined): string[] {
  const ids = new Set<string>();
  for (const list of Object.values(agenda?.weeks ?? {})) {
    for (const entry of list) if (entry.kind === 'visit' && entry.storeId) ids.add(entry.storeId);
  }
  return [...ids].sort();
}

export interface RouteDiff { added: string[]; removed: string[] }

/** Sin ruta anterior no hay comparación (primera agenda: sin aviso). */
export function diffRoute(previous: readonly string[] | null, next: readonly string[]): RouteDiff {
  if (!previous) return { added: [], removed: [] };
  const before = new Set(previous);
  const after = new Set(next);
  return { added: next.filter(id => !before.has(id)), removed: previous.filter(id => !after.has(id)) };
}

/** Lo que se guarda hasta que el vendedor lo cierre: cuántas tiendas nuevas y cuáles salieron. */
export interface PendingRouteNotice { addedCount: number; removedIds: string[]; at: number }

export const routeNoticeFrom = (diff: RouteDiff, now: number): PendingRouteNotice | null =>
  diff.added.length + diff.removed.length === 0 ? null : { addedCount: diff.added.length, removedIds: diff.removed, at: now };

export interface OldRouteDebt { storeId: string; name: string; balance: number; maxDaysOverdue: number }

/** Tiendas de la ruta anterior con fiado abierto, las que más deben primero. */
export function oldRouteDebts(
  removedIds: readonly string[], debts: ReadonlyMap<string, StoreDebt>, names: ReadonlyMap<string, string>,
): OldRouteDebt[] {
  return removedIds
    .flatMap(id => {
      const debt = debts.get(id);
      return debt && debt.balance > 0
        ? [{ storeId: id, name: names.get(id) ?? 'Tienda eliminada', balance: debt.balance, maxDaysOverdue: debt.maxDaysOverdue }]
        : [];
    })
    .sort((a, b) => b.balance - a.balance || a.name.localeCompare(b.name, 'es'));
}

export function routeNoticeTitle(notice: Pick<PendingRouteNotice, 'addedCount' | 'removedIds'>): string {
  if (notice.addedCount > 0) {
    return `Tu ruta cambió: ${notice.addedCount} ${notice.addedCount === 1 ? 'tienda nueva' : 'tiendas nuevas'}`;
  }
  return `Tu ruta cambió: salieron ${notice.removedIds.length} ${notice.removedIds.length === 1 ? 'tienda' : 'tiendas'}`;
}

export const oldRouteDebtLine = (debt: OldRouteDebt): string =>
  `${debt.name}: debe ${formatMoney(debt.balance)}${debt.maxDaysOverdue > 0 ? ` · vencido ${debt.maxDaysOverdue} d` : ''}`;
