import { describe, expect, it } from 'vitest';
import { unwrapSignedFiles } from './workdaySignature';

const signed = (payload: string) => ({
  format: 'cashflow-signed-workday',
  format_version: 1,
  algorithm: 'ed25519',
  public_key: 'aa',
  signature: 'bb',
  payload,
});

describe('unwrapSignedFiles', () => {
  it('abre los firmados y conserva el original por export_id', () => {
    const plain = { fileName: 'a.json', raw: { export_id: 'exp-a' } };
    const envelope = signed(JSON.stringify({ export_id: 'exp-b', sales: [] }));
    const { files, signedByExportId } = unwrapSignedFiles([
      plain,
      { fileName: 'b.json', raw: envelope },
    ]);
    expect(files[0]).toBe(plain);
    expect(files[1].raw).toEqual({ export_id: 'exp-b', sales: [] });
    expect(signedByExportId.get('exp-b')).toBe(envelope);
    expect(signedByExportId.has('exp-a')).toBe(false);
  });

  it('marca como error un contenido firmado que no es JSON', () => {
    const { files } = unwrapSignedFiles([{ fileName: 'c.json', raw: signed('{roto') }]);
    expect(files[0].raw).toBeUndefined();
    expect(files[0].parseError).toMatch(/no es JSON válido/);
  });
});
