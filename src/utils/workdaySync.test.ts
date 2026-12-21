import { describe, expect, it } from 'vitest';
import {
  FIXTURE_TODAY, MOCK_CATALOG, MOCK_INITIAL_WORKDAYS, MOCK_WORKER_PROFILES, redateWorkday, SEED_HISTORY,
} from './testing/workdayFixtures';
import { previewImport, validateWorkday } from './workday';
import { buildCoverage, dayKey, EMPTY_SYNC_STATE, expandBundles } from './workdaySync';

const laura = MOCK_INITIAL_WORKDAYS.find(item => item.worker.id === 'w2')!;
const row = (workdays = SEED_HISTORY, state = EMPTY_SYNC_STATE) =>
  buildCoverage(MOCK_WORKER_PROFILES, workdays, state, FIXTURE_TODAY).find(item => item.worker.id === 'w2')!;

describe('workdaySync', () => {
  it('el historial de ejemplo es válido y se puede importar sin choques', () => {
    SEED_HISTORY.forEach(item => expect(validateWorkday(item).errors).toEqual([]));
    const preview = previewImport(SEED_HISTORY.map((raw, i) => ({ fileName: `${i}`, raw })), [], MOCK_CATALOG);
    expect(preview.accepted).toHaveLength(SEED_HISTORY.length);
  });

  it('señala los días sin archivo y no cuenta domingos ni el día en curso', () => {
    expect(row().missing).toEqual(['2026-12-04', '2026-12-07', '2026-12-08']);
  });

  it('un archivo atrasado cubre su día y queda marcado como tarde', () => {
    const old = redateWorkday(laura, '2026-12-04');
    const state = { ...EMPTY_SYNC_STATE, receipts: { [old.shift.id]: { receivedOn: FIXTURE_TODAY, fileName: 'a.json' } } };
    const result = row([...SEED_HISTORY, old], state);
    expect(result.cells.find(cell => cell.date === '2026-12-04')?.status).toBe('late');
    expect(result.missing).toEqual(['2026-12-07', '2026-12-08']);
  });

  it('un día justificado deja de estar pendiente', () => {
    const result = row(SEED_HISTORY, { ...EMPTY_SYNC_STATE, absences: [dayKey('w2', '2026-12-07')] });
    expect(result.missing).toEqual(['2026-12-04', '2026-12-08']);
  });

  it('acepta varios días en un archivo y rechaza el repetido', () => {
    const day = redateWorkday(laura, '2026-12-08');
    const files = expandBundles([{ fileName: 'paquete.json', raw: { workdays: [day, day] } }]);
    const preview = previewImport(files, SEED_HISTORY, MOCK_CATALOG);
    expect(preview.items.map(item => item.status)).toEqual(['ready', 'duplicate']);
  });
});

describe('seguimiento desde que entra a trabajar', () => {
  it('no pide jornadas de antes ni muestra esos días', () => {
    const worker = { id: 'nuevo', name: 'Nuevo', role: 'Vendedor', since: '2026-12-18' };
    const [row] = buildCoverage([worker], [], { receipts: {}, absences: [] }, '2026-12-21');
    expect(row.cells.map(cell => cell.date)).toEqual(['2026-12-18', '2026-12-19', '2026-12-20', '2026-12-21']);
    // El 20 es domingo y el 21 es hoy.
    expect(row.missing).toEqual(['2026-12-18', '2026-12-19']);
  });
});
