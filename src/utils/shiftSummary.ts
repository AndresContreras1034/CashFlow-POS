import type { GeoPoint, WorkdayExport } from '../types/workforce';
import { computeWorkdayStats } from './workday';

export interface AssignedStore {
  id: string;
  workerId: string | null;
  coordinates: [number, number] | null;
}

export interface ShiftSummary {
  stats: ReturnType<typeof computeWorkdayStats>;
  storesVisited: number;
  /** Solo se conoce si las visitas traen hora de salida; el celular no la registra. */
  timed: boolean;
  /** De llegada a llegada entre tiendas distintas: incluye lo que se demoró atendiendo. */
  avgBetweenMs: number | null;
  distanceKm: number | null;
  route: { visited: number; total: number } | null;
}

/** 0,0 es como llegan las tiendas sin ubicación. */
const real = (point: GeoPoint | null | undefined): point is GeoPoint =>
  Boolean(point) && (point!.latitude !== 0 || point!.longitude !== 0);

export function summarizeShift(workday: WorkdayExport, stores: AssignedStore[]): ShiftSummary {
  const known = new Map<string, GeoPoint>(stores.flatMap(store => store.coordinates
    ? [[`TDA:${store.id}`, { latitude: store.coordinates[0], longitude: store.coordinates[1] }] as [string, GeoPoint]]
    : []));
  const visits = [...workday.visits]
    .sort((a, b) => Date.parse(a.arrived_at) - Date.parse(b.arrived_at))
    .map(visit => {
      const location = [visit.location, known.get(visit.customer_key ?? '')].find(real) ?? null;
      return { ...visit, location };
    });
  const stats = computeWorkdayStats({ ...workday, visits });

  const keys = visits.map(visit => visit.customer_key ?? visit.id);
  const between = visits.slice(1).flatMap((visit, index) => keys[index + 1] === keys[index]
    ? [] : [Date.parse(visit.arrived_at) - Date.parse(visits[index].arrived_at)]);
  const points = [workday.shift.start_location, ...visits.map(visit => visit.location), workday.shift.end_location].filter(real);
  const assigned = stores.filter(store => store.workerId === workday.worker.id);
  const visitedKeys = new Set(keys);

  return {
    stats,
    storesVisited: visitedKeys.size,
    timed: visits.some(visit => visit.departed_at),
    avgBetweenMs: between.length > 0 ? between.reduce((sum, ms) => sum + ms, 0) / between.length : null,
    distanceKm: points.length > 1 ? stats.distanceKm : null,
    route: stats.plan.planned > 0
      ? { visited: stats.plan.visitedPlanned, total: stats.plan.planned }
      : assigned.length > 0
        ? { visited: assigned.filter(store => visitedKeys.has(`TDA:${store.id}`)).length, total: assigned.length }
        : null,
  };
}
