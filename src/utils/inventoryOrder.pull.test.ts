// Bajada de Drive: otra base pasa por encima del número y del nombre; el relé puede adelantarse a mitad de la vuelta.
import { describe, expect, it, vi } from 'vitest';
import { pullFromFolder, type PullDeps, type SyncFolder } from './driveSync';
import { OlderInventoryError } from './inventoryBase';

const folderWith = (name: string, content: string): SyncFolder => ({
  list: async (path: string[]) => (path.join('/') === 'inventario'
    ? [{ name, isDir: false, lastModified: 0, size: content.length }] : []),
  read: async () => content,
} as unknown as SyncFolder);
const file = (extra: Record<string, unknown>) => JSON.stringify({ snapshot_id: 's', ...extra });
const deps = (extra: Partial<PullDeps>): PullDeps => ({
  workerId: 'w1', currentSnapshotId: async () => 's', applyInventory: vi.fn(async () => ({ generatedOn: 'x', updated: 1 })),
  applySetup: () => false, ...extra,
});

describe('orden de inventarios en la bajada', () => {
  it('otra base se aplica aunque el número sea menor y el nombre anterior', async () => {
    const d = deps({ lastSnapshotSeq: () => 90, lastBaseId: () => 'a', lastInventoryName: () => 'Inventario_2026-12-22_10-00.json' });
    const result = await pullFromFolder(folderWith('Inventario_2026-12-01_10-00.json', file({ base_id: 'b', snapshot_seq: 1 })), d);
    expect(result).toMatchObject({ inventory: 'applied', baseId: 'b', snapshotSeq: 1 });
  });

  it('si el relé aplicó uno posterior mientras se leía, no se aplica', async () => {
    let last = 1;
    const d = deps({ lastSnapshotSeq: () => last, currentSnapshotId: async () => { last = 9; return 's'; } });
    const result = await pullFromFolder(folderWith('Inventario_2026-12-22_10-00.json', file({ snapshot_seq: 5 })), d);
    expect(result.inventory).toBe('unchanged');
    expect(d.applyInventory).not.toHaveBeenCalled();
  });

  it('el rechazo por viejo de la base de datos no es un error de sincronización', async () => {
    const d = deps({ applyInventory: async () => { throw new OlderInventoryError(); } });
    const result = await pullFromFolder(folderWith('Inventario_2026-12-22_10-00.json', file({ base_id: 'a' })), d);
    expect(result).toMatchObject({ inventory: 'unchanged', errors: [] });
  });
});
