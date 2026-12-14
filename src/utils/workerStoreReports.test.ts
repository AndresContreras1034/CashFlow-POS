import { describe, expect, it } from 'vitest';
import {
  filterWorkerStoreReports,
  parseWorkerStoreReports,
  parseWorkerStoreReportExport,
  type WorkerStoreReport,
} from './workerStoreReports';

const report = (worker_id: string, store_id: string): WorkerStoreReport => ({
  worker_id,
  store_id,
  report_date: '2026-12-07',
  outcome: 'invoiced',
  no_sale_reason: null,
  sales_total: 25000,
  notes: '',
  submitted_at: '2026-12-07T12:00:00.000Z',
});

describe('worker store reports', () => {
  it('limits visible reports to the signed-in worker and assigned stores', () => {
    const visible = filterWorkerStoreReports(
      [report('w1', 'store-1'), report('w1', 'store-2'), report('w2', 'store-1')],
      'w1',
      new Set(['store-1']),
    );

    expect(visible).toEqual([report('w1', 'store-1')]);
  });

  it('rejects malformed or invalid reports when loading JSON', () => {
    expect(() => parseWorkerStoreReports('{bad json')).toThrow('no es válido');
    expect(() => parseWorkerStoreReports(JSON.stringify([{
      ...report('w1', 'store-1'),
      sales_total: -1,
    }]))).toThrow('datos inválidos');
  });

  it('rejects imported reports for another worker or an unassigned store', () => {
    const makeExport = (entry: WorkerStoreReport) => ({
      schema_version: 1,
      worker: { id: 'w1', name: 'Andrés Rojas' },
      reports: [entry],
    });

    expect(() => parseWorkerStoreReportExport(
      makeExport(report('w2', 'store-1')),
      'w1',
      new Set(['store-1']),
    )).toThrow('otro trabajador');
    expect(() => parseWorkerStoreReportExport(
      makeExport(report('w1', 'store-2')),
      'w1',
      new Set(['store-1']),
    )).toThrow('tiendas no asignadas');
  });
});
