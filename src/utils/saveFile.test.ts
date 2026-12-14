import { beforeEach, describe, expect, it, vi } from 'vitest';
import { saveFile } from './saveFile';

const save = vi.fn();
const writeFile = vi.fn().mockResolvedValue(undefined);
vi.mock('./mobileMode', () => ({ isMobileApp: () => true }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: (options: unknown) => save(options) }));
vi.mock('@tauri-apps/plugin-fs', () => ({ writeFile: (...args: unknown[]) => writeFile(...args) }));

describe('saveFile en el celular', () => {
  beforeEach(() => vi.clearAllMocks());
  const run = async (path: string | null) => {
    save.mockResolvedValue(path);
    return saveFile('a.json', new Blob(['{}']));
  };

  it('en el teléfono reabre el archivo para que Android lo mida', async () => {
    expect(await run('content://com.android.providers.downloads.documents/document/1')).toBe(true);
    expect(writeFile).toHaveBeenCalledTimes(2);
  });

  it('en la nube escribe una sola vez', async () => {
    await run('content://com.google.android.apps.docs.storage/document/acc%3D1');
    expect(writeFile).toHaveBeenCalledTimes(1);
  });

  it('si se cancela no escribe nada', async () => {
    expect(await run(null)).toBe(false);
    expect(writeFile).not.toHaveBeenCalled();
  });
});
