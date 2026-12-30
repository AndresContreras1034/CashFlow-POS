import { describe, expect, it } from 'vitest';
import { MOCK_INITIAL_WORKDAYS } from './testing/workdayFixtures';
import { OTHER_DATABASE_REASON } from './baseIdentity';
import { previewImport } from './workday';

const BASE = '2b6f0c1a-1111-4222-8333-944455556666';
const preview = (baseIdInFile: unknown) => previewImport(
  [{ fileName: 'a.json', raw: { ...MOCK_INITIAL_WORKDAYS[0], ...(baseIdInFile === undefined ? {} : { base_id: baseIdInFile }) } }],
  [], [], { baseId: BASE },
);

describe('identidad de la base en la vista previa', () => {
  it('sin base_id, vacío o el propio: se acepta como siempre', () => {
    for (const value of [undefined, null, '', BASE, BASE.toUpperCase()]) {
      expect(preview(value).items[0].status).toBe('ready');
    }
  });

  it('de otra base (o ilegible): se rechaza el archivo entero con motivo claro', () => {
    for (const value of ['9c000000-0000-4000-8000-000000000000', 7]) {
      const result = preview(value);
      expect(result.items[0]).toMatchObject({ status: 'invalid', reason: OTHER_DATABASE_REASON });
      expect(result.accepted).toHaveLength(0);
    }
  });
});
