/**
 * Orden de ruta del día (QOE-03): usa el `position` de las visitas de `agenda.json`.
 * Sin agenda (o sin visitas ese día) todo devuelve el orden que ya había.
 */
import { entriesOfDay, type Agenda } from './agenda';

/** Ids de tienda de las visitas de ese día, en orden de ruta y sin repetir. */
export function routeStoreIds(agenda: Agenda | null | undefined, day: string): string[] {
  if (!agenda) return [];
  const ids: string[] = [];
  for (const entry of entriesOfDay(agenda, day)) {
    if (entry.kind === 'visit' && entry.storeId && !ids.includes(entry.storeId)) ids.push(entry.storeId);
  }
  return ids;
}

/** Orden estable: primero las de la ruta (en su orden), luego el resto como venía. Sin ruta no cambia nada. */
export function orderByRoute<T extends { id: string }>(items: readonly T[], routeIds: readonly string[]): T[] {
  if (routeIds.length === 0) return [...items];
  const index = new Map(routeIds.map((id, position) => [id, position]));
  const rank = (item: T) => index.get(item.id) ?? Number.POSITIVE_INFINITY;
  return [...items].sort((a, b) => {
    const ra = rank(a);
    const rb = rank(b);
    if (ra === rb) return 0; // ambos fuera de ruta (Infinity - Infinity no sirve)
    return ra < rb ? -1 : 1;
  });
}

/**
 * Primer negocio de la ruta que aún no se atiende, saltando los ya atendidos y el actual.
 * null si no hay ruta o ya se hizo todo.
 */
export function nextRouteStore<T extends { id: string }>(
  items: readonly T[], routeIds: readonly string[], attended: ReadonlySet<string>, currentId?: string | null,
): T | null {
  const byId = new Map(items.map(item => [item.id, item]));
  for (const id of routeIds) {
    if (id === currentId || attended.has(id)) continue;
    const found = byId.get(id);
    if (found) return found;
  }
  return null;
}
