import { beforeEach, describe, expect, it, vi } from 'vitest';
import { saveFile } from './saveFile';

const save = vi.fn();
const writeFile = vi.fn().mockResolvedValue(undefined);
const written: number[] = [];
const close = vi.fn().mockResolvedValue(undefined);
// Escribe como mucho 300 KB por llamada, como puede hacer el sistema.
const write = vi.fn(async (data: Uint8Array) => {
  const count = Math.min(data.length, 300 * 1024);
  for (const byte of data.subarray(0, count)) written.push(byte);
  return count;
});
const open = vi.fn(async () => ({ write, close }));
vi.mock('./mobileMode', () => ({ isMobileApp: () => true }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: (options: unknown) => save(options) }));
vi.mock('@tauri-apps/plugin-fs', () => ({
  writeFile: (...args: unknown[]) => writeFile(...args),
  open: (...args: unknown[]) => open(...(args as [])),
}));

const LOCAL = 'content://com.android.providers.downloads.documents/document/1';

describe('saveFile en el celular', () => {
  beforeEach(() => { vi.clearAllMocks(); written.length = 0; });
  const run = async (path: string | null, content = new Blob(['{}'])) => {
    save.mockResolvedValue(path);
    return saveFile('a.json', content);
  };

  it('escribe un archivo grande por trozos y completo', async () => {
    const bytes = new Uint8Array(1_200_000).map((_, i) => i % 251);
    await run(LOCAL, new Blob([bytes]));
    expect(Math.max(...write.mock.calls.map(([data]) => data.length))).toBeLessThanOrEqual(512 * 1024);
    expect(written.length).toBe(bytes.length);
    expect(written.every((value, i) => value === bytes[i])).toBe(true);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('si la escritura se detiene, avisa y cierra el archivo', async () => {
    write.mockResolvedValueOnce(0);
    await expect(run(LOCAL)).rejects.toThrow('completo');
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('en el teléfono reabre el archivo para que Android lo mida', async () => {
    expect(await run(LOCAL)).toBe(true);
    expect(writeFile).toHaveBeenCalledTimes(1);
  });

  it('en la nube no añade nada después', async () => {
    await run('content://com.google.android.apps.docs.storage/document/acc%3D1');
    expect(open).toHaveBeenCalledTimes(1);
    expect(writeFile).not.toHaveBeenCalled();
  });

  it('si se cancela no escribe nada', async () => {
    expect(await run(null)).toBe(false);
    expect(open).not.toHaveBeenCalled();
  });
});
