import { SIN_MUNICIPIO, type RouteStore } from './routes';

/** Una tienda que se puede agregar a un día de la agenda de un trabajador. */
export interface AddableStore {
  store: RouteStore;
  /** `mine` = ya es del trabajador; `free` = sin trabajador (se asigna al agregar); `other` = de otro (no se ofrece). */
  owner: 'mine' | 'free' | 'other';
}

const fold = (text: string): string =>
  text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

/**
 * Tiendas que se pueden agregar al día: las del trabajador y las que no tienen dueño,
 * menos las que ya están ese día. Las de otro trabajador no se ofrecen (una tienda, un trabajador:
 * quitársela a otro se hace en Trabajadores, no por accidente desde la agenda).
 */
export function addableStores(
  stores: readonly RouteStore[], workerId: string, usedStoreIds: ReadonlySet<number>,
): AddableStore[] {
  const out: AddableStore[] = [];
  for (const store of stores) {
    if (usedStoreIds.has(Number(store.id))) continue;
    if (store.workerId === workerId) out.push({ store, owner: 'mine' });
    else if (store.workerId === null) out.push({ store, owner: 'free' });
  }
  return out;
}

/** Filtro en memoria por texto (nombre o dirección, sin tildes) y municipio. */
export function filterAddable(
  items: readonly AddableStore[], query: string, municipality: string,
): AddableStore[] {
  const needle = fold(query);
  return items.filter(({ store }) =>
    (municipality === '' || store.municipality === municipality)
    && (needle === '' || fold(`${store.name} ${store.address}`).includes(needle)));
}

export function municipalitiesOf(items: readonly AddableStore[]): string[] {
  const set = new Set(items.map(item => item.store.municipality || SIN_MUNICIPIO));
  return [...set].sort((a, b) => a.localeCompare(b, 'es'));
}

/** Qué hay que hacer para agregar la selección: asignar las libres y luego guardar el día. */
export function planAddStores(
  items: readonly AddableStore[], selected: ReadonlySet<string>,
): { toAssign: string[]; toVisit: number[] } {
  const chosen = items.filter(item => selected.has(item.store.id));
  return {
    toAssign: chosen.filter(item => item.owner === 'free').map(item => item.store.id),
    toVisit: chosen.map(item => Number(item.store.id)),
  };
}

export function addSummary(count: number, assigned: number): string {
  const base = `${count} ${count === 1 ? 'tienda agregada' : 'tiendas agregadas'} al día`;
  return assigned > 0 ? `${base} (${assigned} ${assigned === 1 ? 'se asignó' : 'se asignaron'} al trabajador)` : base;
}
