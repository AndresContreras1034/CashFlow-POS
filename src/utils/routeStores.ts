import type { WorkerProfile } from '../types/workforce';

export interface RouteStore {
  id: string;
  name: string;
  address: string;
  municipality: string;
  coordinates: [number, number];
  osmUrl?: string;
  notes?: string;
  phone?: string;
  /** Persona de contacto (opcional; solo tiendas creadas en el celular). */
  contactName?: string;
  /** Barrio o punto de referencia (opcional). */
  neighborhood?: string;
  /** Tipo de negocio (opcional). */
  businessType?: string;
  approximate?: boolean;
}

/** Tipos de negocio para el alta de una tienda (opcional). */
export const BUSINESS_TYPES = ['Tienda de barrio', 'Minimercado', 'Panadería', 'Cafetería o restaurante', 'Droguería', 'Otro'] as const;

export type StoreAssignments = Record<string, string | null>;

const ROUTE_COLORS = ['#2563eb', '#db2777', '#7c3aed', '#0891b2', '#ea580c', '#65a30d'];

export function getWorkerRouteColor(_worker: WorkerProfile, index: number): string {
  return ROUTE_COLORS[index % ROUTE_COLORS.length];
}

/** Con esto se reconoce que dos filas son la misma tienda. */
export const storeKey = (store: Pick<RouteStore, 'name' | 'municipality'>): string =>
  `${store.name}|${store.municipality}`.trim().toLocaleLowerCase('es');

export function getAssignedStores(
  stores: RouteStore[],
  assignments: StoreAssignments,
  workerId: string,
): RouteStore[] {
  const own = stores.filter(store => assignments[store.id] === workerId);
  const fromPc = new Set(own.filter(store => !store.id.startsWith('store-')).map(storeKey));
  // La tienda creada aquí vuelve del PC con su número: se muestra una sola vez.
  return own
    .filter(store => !store.id.startsWith('store-') || !fromPc.has(storeKey(store)))
    .sort((a, b) => b.coordinates[0] - a.coordinates[0] || a.coordinates[1] - b.coordinates[1]);
}
