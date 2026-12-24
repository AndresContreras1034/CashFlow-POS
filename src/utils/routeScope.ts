/**
 * «Hoy / Todas» (R-1): las rutas son por día, así que el vendedor puede ver solo las tiendas que le tocan hoy.
 * Lógica pura; la agenda (`weeks["1".."7"]`, 1 = lunes) ya llega ordenada por `routeStoreIds`.
 */
import { orderByRoute } from './routeOrder';
import { readStored, writeStored } from './mobileStorage';

export type RouteScope = 'today' | 'all';

/** Clave propia en localStorage (no toca la base del celular). Guarda la elección con su día. */
export const ROUTE_SCOPE_KEY = 'cashflow.mobile.routeScope';

/** Tiendas de hoy en el orden de la ruta; ignora ids de la ruta que ya no son del vendedor. */
export function todayStores<T extends { id: string }>(stores: readonly T[], routeIds: readonly string[]): T[] {
  if (routeIds.length === 0) return [];
  const ids = new Set(routeIds);
  return orderByRoute(stores.filter(store => ids.has(store.id)), routeIds);
}

/** Alcance efectivo: sin tiendas hoy siempre «Todas» (con aviso); si no, la elección o «Hoy» por defecto. */
export function effectiveScope(choice: RouteScope | null, todayCount: number): { scope: RouteScope; noToday: boolean } {
  if (todayCount === 0) return { scope: 'all', noToday: true };
  return { scope: choice ?? 'today', noToday: false };
}

/** Última elección del día; una elección de otro día se descarta (cada día empieza en «Hoy»). */
export function readScopeChoice(day: string): RouteScope | null {
  const stored = readStored<{ day?: unknown; scope?: unknown }>(ROUTE_SCOPE_KEY);
  if (!stored || stored.day !== day) return null;
  return stored.scope === 'today' || stored.scope === 'all' ? stored.scope : null;
}

export function writeScopeChoice(day: string, scope: RouteScope): void {
  writeStored(ROUTE_SCOPE_KEY, { day, scope });
}
