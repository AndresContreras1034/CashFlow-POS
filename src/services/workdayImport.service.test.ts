import { describe, expect, it, vi } from 'vitest';
import { MOCK_INITIAL_WORKDAYS } from '../test/fixtures';
import { importWorkdays, summarizeImport, type WorkdaySalesImportReport } from './workdayImport.service';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

const report = (over: Partial<WorkdaySalesImportReport> = {}): WorkdaySalesImportReport => ({
  export_id: 'e', device_id: 'd', imported: [], rejected: [], replayed: false, ...over,
});

describe('importación de jornadas a la base de datos', () => {
  it('sigue con las demás aunque una falle y resume el resultado', async () => {
    const [first, second] = MOCK_INITIAL_WORKDAYS;
    const calls: string[] = [];
    const outcomes = await importWorkdays([first, second], async workday => {
      calls.push(workday.export_id);
      if (workday === first) throw new Error('export_id ya fue usado con un contenido diferente');
      return report({
        imported: [{ source_sale_id: 's1', source_invoice: 'A-1', sale_id: 10 }],
        rejected: [{ source_sale_id: 's2', reason: 'producto desconocido' }],
      });
    });
    expect(calls).toHaveLength(2);
    expect(outcomes[0].error).toContain('contenido diferente');
    expect(summarizeImport(outcomes)).toEqual({ imported: 1, rejected: 1, replayed: 0, failed: 1 });
  });

  it('cuenta las jornadas que ya estaban importadas', () => {
    const summary = summarizeImport([
      { workerName: 'a', exportId: '1', report: report({ replayed: true }) },
      { workerName: 'b', exportId: '2', report: report({ imported: [{ source_sale_id: 'x', source_invoice: 'B', sale_id: 1 }] }) },
    ]);
    expect(summary).toEqual({ imported: 1, rejected: 0, replayed: 1, failed: 0 });
  });
});
