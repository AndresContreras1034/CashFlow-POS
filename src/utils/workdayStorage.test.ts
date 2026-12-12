import { describe, expect, it } from 'vitest';
import { MOCK_INITIAL_WORKDAYS } from '../test/fixtures';
import { loadWorkdays, saveWorkdays } from './workdayStorage';

const memory = () => {
  const data = new Map<string, string>();
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
};

describe('jornadas guardadas', () => {
  it('conserva las jornadas entre sesiones', () => {
    const storage = memory();
    saveWorkdays(MOCK_INITIAL_WORKDAYS, storage);
    expect(loadWorkdays(storage)).toEqual(MOCK_INITIAL_WORKDAYS);
  });
  it('ignora datos dañados', () => {
    expect(loadWorkdays({ getItem: () => '{no es json' })).toEqual([]);
    expect(loadWorkdays({ getItem: () => '[1,{"export_id":"x"}]' })).toEqual([]);
  });
});
