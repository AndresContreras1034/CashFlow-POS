import { describe, expect, it } from 'vitest';
import type { WorkdayExport, WorkdayVisit } from '../types/workforce';
import { summarizeShift } from './shiftSummary';

const visit = (id: number, store: number, time: string): WorkdayVisit => ({
  id: `v${id}`, sequence: id, planned_stop: null, customer_key: `TDA:${store}`, customer_name: null,
  arrived_at: `2026-12-21T${time}:00-05:00`, departed_at: null, checkin_method: 'manual',
  location: null, outcome: 'invoiced', no_sale_reason: null, notes: null,
});
const workday = (visits: WorkdayVisit[]): WorkdayExport => ({
  schema_version: 1, export_id: 'e', exported_at: '2026-12-21T14:00:00-05:00',
  source: { application: 'CashFlow-POS', device_id: 'movil-w' },
  worker: { id: 'w', name: 'Ana' }, route: null,
  shift: {
    id: 's', opened_at: '2026-12-21T12:00:00-05:00', closed_at: '2026-12-21T13:00:00-05:00',
    timezone: 'America/Bogota', start_location: null, end_location: null, breaks: [],
  },
  cash: null, customers_registered: [], visits, sales: [],
  summary: { visits_count: visits.length, sales_count: 0, sales_total: 0 },
});
const stores = [
  { id: '1', workerId: 'w', coordinates: [4.3, -74.3] as [number, number] },
  { id: '2', workerId: 'w', coordinates: [4.4, -74.3] as [number, number] },
  { id: '3', workerId: 'w', coordinates: null },
  { id: '4', workerId: 'otro', coordinates: null },
];

describe('summarizeShift', () => {
  it('resume una jornada del celular sin horas de salida', () => {
    const result = summarizeShift(workday([visit(1, 1, '12:00'), visit(2, 1, '12:05'), visit(3, 2, '12:35')]), stores);
    expect(result.timed).toBe(false);
    expect(result.storesVisited).toBe(2);
    expect(result.avgBetweenMs).toBe(30 * 60_000);
    expect(result.distanceKm).toBeGreaterThan(10);
    expect(result.route).toEqual({ visited: 2, total: 3 });
  });
  it('no inventa distancia ni tiempos con una sola tienda', () => {
    const result = summarizeShift(workday([visit(1, 3, '12:00')]), stores);
    expect(result.distanceKm).toBeNull();
    expect(result.avgBetweenMs).toBeNull();
  });
});
