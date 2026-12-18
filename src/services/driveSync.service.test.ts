import { beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
const unconfirmed = vi.fn(async (): Promise<unknown[]> => []);
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock('../utils/mobileMode', () => ({ isMobileApp: () => true }));
vi.mock('../utils/workerProfile', () => ({
  getWorkerProfile: () => ({ id: 'w1', name: 'Ana' }), saveMobileBusiness: () => undefined,
}));
vi.mock('./mobileApp.service', () => ({
  advanceSales: async () => [], applyInventory: vi.fn(), currentSnapshotId: async () => undefined,
  getWorkdayExport: vi.fn(), refreshProducts: () => undefined, unconfirmedWorkdays: () => unconfirmed(),
}));

import { pickSyncFolder, syncAdvances, syncCycle } from './driveSync.service';
import { loadQueue, loadSyncState } from '../utils/driveSync';

const memory = new Map<string, string>();
/** Carpeta nativa de mentira: `root` son las subcarpetas de la elegida. */
const native = (name: string, root: string[]) => invoke.mockImplementation(
  async (_: string, { command, args }: { command: string; args: { path?: string[] } }) => {
    if (command === 'pickFolder') return { uri: 'content://x', name };
    if (command === 'list') {
      return { entries: args.path?.length ? [] : root.map(entry => ({ name: entry, isDir: true, lastModified: 1, size: 0 })) };
    }
    return { result: 'created' };
  },
);

beforeEach(() => {
  memory.clear();
  invoke.mockReset();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => { memory.set(key, value); },
  });
});

describe('carpeta de sincronización del celular', () => {
  it('rechaza una carpeta que no es la del PC', async () => {
    native('Descargas', ['fotos']);
    await expect(pickSyncFolder()).rejects.toThrow('CashFlow-Sync');
    expect(loadSyncState().folderUri).toBeNull();
  });

  it('al elegirla encola las jornadas que el PC no ha confirmado', async () => {
    native('CashFlow-Sync', ['jornadas', 'inventario']);
    unconfirmed.mockResolvedValueOnce([
      { export_id: 'exp-1', worker: { id: 'w1' }, shift: { opened_at: '2026-12-18T08:00:00' } },
    ]);
    expect(await pickSyncFolder()).toBe(true);
    expect(loadQueue().map(item => item.exportId)).toEqual(['exp-1']);
  });

  it('el aviso de los avances se quita cuando la siguiente vuelta sale bien', async () => {
    native('CashFlow-Sync', ['jornadas', 'inventario']);
    await pickSyncFolder();
    const working = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (name: string, request: { command: string }) => {
      if (request.command === 'write') throw new Error('sin espacio');
      return working(name, request);
    });
    await syncAdvances();
    expect(loadSyncState().lastAdvanceError).toBe('sin espacio');
    invoke.mockImplementation(working);
    await syncAdvances();
    expect(loadSyncState().lastAdvanceError).toBeNull();
  });

  it('una vuelta pedida a mano no se conforma con la automática en curso', async () => {
    native('CashFlow-Sync', ['jornadas', 'inventario']);
    await pickSyncFolder();
    const automatic = syncCycle();
    const manual = syncCycle(true);
    expect(manual).not.toBe(automatic);
    expect(syncCycle()).toBe(manual);
    await manual;
  });

  it('varios avisos seguidos comparten una sola vuelta', async () => {
    native('CashFlow-Sync', ['jornadas', 'inventario']);
    await pickSyncFolder();
    const first = syncCycle();
    expect(syncCycle()).toBe(first);
    await first;
    expect(syncCycle()).not.toBe(first);
  });
});
