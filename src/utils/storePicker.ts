import type { RouteStore } from './routeStores';
import { orderByRoute } from './routeOrder';

/** Sin tildes ni mayúsculas: en el celular se busca «jose» y no «José». */
const plain = (text: string) => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

/** ¿El texto contiene todas las palabras de la búsqueda (sin tildes ni mayúsculas)? Búsqueda vacía = sí. */
export const matchesQuery = (text: string, query: string): boolean => {
  const words = plain(query).split(/\s+/).filter(Boolean);
  const haystack = plain(text);
  return words.every(word => haystack.includes(word));
};

/**
 * Texto en el que se busca una tienda: nombre, dirección, municipio, barrio, contacto y teléfono.
 * El teléfono entra también solo con dígitos, así «3001234567» encuentra «300 123 4567» y «(300) 123-4567».
 */
export const storeSearchText = (store: Pick<RouteStore, 'name' | 'address' | 'municipality' | 'neighborhood' | 'contactName' | 'phone'>): string =>
  [store.name, store.address, store.municipality, store.neighborhood, store.contactName, store.phone, store.phone?.replace(/\D/g, '')]
    .filter(Boolean).join(' ');

/** Todas las palabras deben aparecer; las tiendas ya atendidas hoy quedan al final. */
export function pickStores(
  stores: RouteStore[],
  { query, municipality, visited, routeIds = [], onlyIds }: {
    query: string; municipality: string; visited: ReadonlySet<string>;
    /** Orden de ruta del día (agenda); vacío = el orden de siempre. */
    routeIds?: readonly string[];
    /** «Hoy»: solo estas tiendas (en el orden de la ruta). Sin esto se ven todas. */
    onlyIds?: ReadonlySet<string>;
  },
): RouteStore[] {
  const words = plain(query).split(/\s+/).filter(Boolean);
  return orderByRoute(stores, routeIds)
    .filter(store => {
      if (onlyIds && !onlyIds.has(store.id)) return false;
      if (municipality && store.municipality !== municipality) return false;
      const text = plain(storeSearchText(store));
      return words.every(word => text.includes(word));
    })
    .sort((a, b) => Number(visited.has(a.id)) - Number(visited.has(b.id)));
}
