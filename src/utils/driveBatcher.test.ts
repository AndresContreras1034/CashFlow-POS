import { describe, expect, it } from 'vitest';
import { runCoalesced } from './driveBatcher';
import type { BatchOp, BatchResult, FolderEntry, SyncFolder } from './driveSync';

/** Carpeta de mentira que cuenta cuántas tandas (llamadas) recibe. */
function fake(options: { batch?: boolean } = {}) {
  const batches: BatchOp[][] = [];
  const direct: string[] = [];
  const answer = (op: BatchOp): BatchResult => {
    if (op.command === 'list') return { ok: true, entries: [{ name: op.path.join('/'), isDir: false, lastModified: 1, size: 1 }] };
    if (op.command === 'read') return { ok: op.name !== 'mal', ...(op.name === 'mal' ? { error: 'falló' } : { content: op.name }) } as BatchResult;
    return { ok: true, result: 'created' };
  };
  const folder: SyncFolder = {
    list: async path => { direct.push('list'); return (answer({ command: 'list', path }) as unknown as { entries: FolderEntry[] }).entries; },
    read: async (_, name) => { direct.push('read'); return name; },
    write: async () => { direct.push('write'); return 'created'; },
    ...(options.batch === false ? {} : { batch: async ops => { batches.push(ops); return ops.map(answer); } }),
  };
  return { folder, batches, direct };
}

describe('runCoalesced', () => {
  it('junta lo que piden varias tareas a la vez, en dos tandas si hay una lectura después de una lista', async () => {
    const { folder, batches } = fake();
    const task = (path: string) => async (f: SyncFolder) => {
      const [entry] = await f.list([path]);
      return f.read([path], entry.name);
    };
    const results = await runCoalesced(folder, [task('a'), task('b'), task('c')]);
    expect(results).toEqual(['a', 'b', 'c']);
    expect(batches.map(b => b.length)).toEqual([3, 3]);
  });

  it('una tarea sin pedidos no frena a las demás y un error queda en su operación', async () => {
    const { folder, batches } = fake();
    const results = await runCoalesced<unknown>(folder, [
      async () => 'nada',
      async f => f.read([], 'mal').catch(error => (error as Error).message),
      async f => f.write(['x'], 'a.json', '{}'),
    ]);
    expect(results).toEqual(['nada', 'falló', 'created']);
    expect(batches).toHaveLength(1);
  });

  it('sin batch en la carpeta, las tareas corren una tras otra', async () => {
    const { folder, direct } = fake({ batch: false });
    await runCoalesced(folder, [f => f.list(['a']), f => f.list(['b'])]);
    expect(direct).toEqual(['list', 'list']);
  });

  it('si la tanda falla, todas las tareas esperando reciben el error', async () => {
    const { folder } = fake();
    folder.batch = async () => { throw new Error('Sin conexión con Drive. Se reintentará.'); };
    const results = await runCoalesced(folder, [f => f.list(['a']).catch(e => (e as Error).message), f => f.list(['b']).catch(e => (e as Error).message)]);
    expect(results).toEqual(['Sin conexión con Drive. Se reintentará.', 'Sin conexión con Drive. Se reintentará.']);
  });
});
