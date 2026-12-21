import type { RouteStore } from './routeStores';

/** Sin tildes ni mayúsculas: en el celular se busca «jose» y no «José». */
const plain = (text: string) => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

/** Todas las palabras deben aparecer; las tiendas ya atendidas hoy quedan al final. */
export function pickStores(
  stores: RouteStore[],
  { query, municipality, visited }: { query: string; municipality: string; visited: ReadonlySet<string> },
): RouteStore[] {
  const words = plain(query).split(/\s+/).filter(Boolean);
  return stores
    .filter(store => {
      if (municipality && store.municipality !== municipality) return false;
      const text = plain(`${store.name} ${store.address} ${store.municipality}`);
      return words.every(word => text.includes(word));
    })
    .sort((a, b) => Number(visited.has(a.id)) - Number(visited.has(b.id)));
}
