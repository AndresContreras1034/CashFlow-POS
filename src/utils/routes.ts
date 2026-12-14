import type { WorkerProfile } from '../types/workforce';

/** Parada de ruta: un cliente activo, con su vendedor encargado. */
export interface RouteStore {
  id: string;
  name: string;
  address: string;
  municipality: string;
  /** `null` si ninguna jornada ha traído la ubicación de la tienda. */
  coordinates: [number, number] | null;
  workerId: string | null;
}

const COLORS = ['#0f766e', '#c2410c', '#1d4ed8', '#7c3aed', '#be123c', '#0e7490', '#4d7c0f', '#a21caf'];
export const UNASSIGNED_COLOR = '#64748b';

export const getWorkerRouteColor = (_worker: WorkerProfile, index: number): string =>
  COLORS[Math.max(index, 0) % COLORS.length];

/** El municipio es lo que va después de la última coma de la dirección. */
export function municipalityOf(address: string | null): string {
  const parts = (address ?? '').split(',').map(part => part.trim()).filter(Boolean);
  return parts.length > 1 ? parts[parts.length - 1] : 'Sin municipio';
}

export const storesOf = (stores: RouteStore[], workerId: string): RouteStore[] =>
  stores.filter(store => store.workerId === workerId);
