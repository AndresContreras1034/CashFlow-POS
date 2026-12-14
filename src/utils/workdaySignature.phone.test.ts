import { describe, expect, it } from 'vitest';
import bundle from '../../src-tauri/tests/data/jornada-firmada-celular.json';
import { previewImport } from './workday';
import { unwrapSignedFiles } from './workdaySignature';
import { expandBundles } from './workdaySync';

// El mismo archivo que importa `tests/workday_phone_signed.rs`.
describe('archivo firmado del celular con varios días', () => {
  it('se abre como dos jornadas listas y conserva cada firma', () => {
    const { files, signedByExportId } = unwrapSignedFiles(
      expandBundles([{ fileName: 'jornadas.json', raw: bundle }]),
    );
    const preview = previewImport(files, [], []);

    expect(preview.items.map(item => [item.status, item.errors])).toEqual([['ready', []], ['ready', []]]);
    expect([...signedByExportId.keys()]).toEqual(preview.accepted.map(workday => workday.export_id));
    expect([...signedByExportId.values()]).toEqual(bundle.workdays);
  });
});
