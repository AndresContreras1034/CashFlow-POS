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
  approximate?: boolean;
}

export type StoreAssignments = Record<string, string | null>;

const ROUTE_COLORS = ['#2563eb', '#db2777', '#7c3aed', '#0891b2', '#ea580c', '#65a30d'];

export function getWorkerRouteColor(_worker: WorkerProfile, index: number): string {
  return ROUTE_COLORS[index % ROUTE_COLORS.length];
}

export function getAssignedStores(
  stores: RouteStore[],
  assignments: StoreAssignments,
  workerId: string,
): RouteStore[] {
  return stores
    .filter(store => assignments[store.id] === workerId)
    .sort((a, b) => b.coordinates[0] - a.coordinates[0] || a.coordinates[1] - b.coordinates[1]);
}
