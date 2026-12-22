import { describe, expect, it } from 'vitest';
import type { WorkdayExport } from '../types/workforce';
import { consolidate, mergeByWorker } from './workday';

const send = (id: string, departed: string | null, outcome: 'invoiced' | 'no_sale'): WorkdayExport => ({
  schema_version: 1, export_id: id, exported_at: '2026-12-21T13:00:00-05:00',
  source: { application: 'CashFlow-POS', device_id: 'movil-w' },
  worker: { id: 'w', name: 'Ana' }, route: null,
  shift: {
    id, opened_at: '2026-12-21T12:00:00-05:00', closed_at: '2026-12-21T12:30:00-05:00',
    timezone: 'America/Bogota', start_location: null, end_location: null, breaks: [],
  },
  cash: null, customers_registered: [], sales: [],
  visits: [{
    id: `v-${id}`, sequence: 1, planned_stop: null, customer_key: 'TDA:7', customer_name: 'La 7',
    arrived_at: '2026-12-21T12:00:00-05:00', departed_at: departed, checkin_method: 'manual',
    location: null, outcome, no_sale_reason: outcome === 'no_sale' ? 'other' : null, notes: null,
  }],
  summary: { visits_count: 1, sales_count: 0, sales_total: 0 },
});

describe('venta y salida de la misma visita', () => {
  const workdays = [send('a', null, 'invoiced'), send('b', '2026-12-21T12:20:00-05:00', 'invoiced')];
  it('el recorrido muestra una sola parada con su salida', () => {
    const [day] = mergeByWorker(workdays);
    expect(day.visits).toHaveLength(1);
    expect(day.visits[0].departed_at).toBe('2026-12-21T12:20:00-05:00');
  });
  it('los totales la cuentan una vez', () => {
    expect(consolidate(workdays).visits).toBe(1);
  });
});
