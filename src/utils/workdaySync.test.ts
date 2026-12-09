import { describe, expect, it } from 'vitest';
import { MOCK_CATALOG, MOCK_INITIAL_WORKDAYS } from './mockWorkdays';
import { MOCK_WORKER_PROFILES } from './mockWorkforce';
import { previewImport, validateWorkday } from './workday';
import {
  buildCoverage, currentCatalog, dayKey, DEMO_TODAY, EMPTY_SYNC_STATE,
  expandBundles, redateWorkday, SEED_HISTORY,
} from './workdaySync';

const laura = MOCK_INITIAL_WORKDAYS.find(item => item.worker.id === 'w2')!;
const row = (workdays = SEED_HISTORY, state = EMPTY_SYNC_STATE) =>
  buildCoverage(MOCK_WORKER_PROFILES, workdays, state, DEMO_TODAY).find(item => item.worker.id === 'w2')!;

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
    const state = { ...EMPTY_SYNC_STATE, receipts: { [old.shift.id]: { receivedOn: DEMO_TODAY, fileName: 'a.json' } } };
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

  it('el inventario no depende del orden de llegada', () => {
    const a = redateWorkday(laura, '2026-12-07');
    const b = redateWorkday(laura, '2026-12-08');
    expect(currentCatalog([a, b])).toEqual(currentCatalog([b, a]));
  });
});
