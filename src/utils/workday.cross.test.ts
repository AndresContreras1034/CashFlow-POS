import { describe, expect, it } from 'vitest';
import { previewImport } from './workday';
import { unwrapSignedFiles } from './workdaySignature';
import { expandBundles } from './workdaySync';

// M5 (contrato cruzado): las jornadas que generó el código REAL del celular (`src-tauri/tests/data/cross`)
// también tienen que pasar el validador de recepción del frontend del PC, antes de llegar a Rust
// (`tests/cross_contract_phone.rs` hace lo mismo con el importador de Rust).
const files = import.meta.glob('../../src-tauri/tests/data/cross/*.json', { eager: true, import: 'default' }) as Record<string, unknown>;
const legacy = import.meta.glob('../../src-tauri/tests/data/cross/apk-anterior/*.json', { eager: true, import: 'default' }) as Record<string, unknown>;

describe('M5: jornadas del celular contra el validador de recepción del PC', () => {
  it('hay fixtures', () => {
    expect(Object.keys(files).length).toBeGreaterThanOrEqual(11);
    expect(Object.keys(legacy).length).toBeGreaterThanOrEqual(2);
  });

  for (const [path, raw] of [...Object.entries(files), ...Object.entries(legacy)]) {
    it(`${path.split('/').slice(-2).join('/')} queda lista para importar y conserva la firma`, () => {
      const { files: opened, signedByExportId } = unwrapSignedFiles(expandBundles([{ fileName: path, raw }]));
      const preview = previewImport(opened, [], []);
      expect(preview.items.map(item => [item.status, item.errors])).toEqual(opened.map(() => ['ready', []]));
      expect(signedByExportId.size).toBe(opened.length);
    });
  }
});
