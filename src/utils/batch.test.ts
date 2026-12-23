import { describe, expect, it } from 'vitest';
import {
  filterByWorker, pruneSelection, runBatch, summarizeBatch, toggleSelection, workerOptions,
  type BatchProgress,
} from './batch';

describe('runBatch', () => {
  it('llama una por una y en orden', async () => {
    const calls: number[] = [];
    let running = 0;
    let maxRunning = 0;
    const result = await runBatch([1, 2, 3, 4], async item => {
      running += 1; maxRunning = Math.max(maxRunning, running);
      await Promise.resolve();
      calls.push(item);
      running -= 1;
    });
    expect(calls).toEqual([1, 2, 3, 4]);
    expect(maxRunning).toBe(1);
    expect(result.done).toEqual([1, 2, 3, 4]);
    expect(result.failed).toEqual([]);
  });

  it('si una falla sigue con las demás y anota por qué', async () => {
    const calls: string[] = [];
    const result = await runBatch(['a', 'b', 'c', 'd'], async item => {
      calls.push(item);
      if (item === 'b') throw new Error('Período liquidado');
      if (item === 'c') throw 'Stock insuficiente';
    });
    expect(calls).toEqual(['a', 'b', 'c', 'd']);
    expect(result.done).toEqual(['a', 'd']);
    expect(result.failed).toEqual([
      { item: 'b', error: 'Período liquidado' },
      { item: 'c', error: 'Stock insuficiente' },
    ]);
  });

  it('un {error} devuelto cuenta como fallo (comandos que responden «no se pudo» sin lanzar)', async () => {
    const result = await runBatch([1, 2], async item => (item === 2 ? { error: 'Sigue pendiente' } : undefined));
    expect(result.done).toEqual([1]);
    expect(result.failed).toEqual([{ item: 2, error: 'Sigue pendiente' }]);
  });

  it('informa el avance: cuántas van, cuántas son y cuál se procesa', async () => {
    const seen: BatchProgress<string>[] = [];
    await runBatch(['x', 'y'], async () => undefined, progress => seen.push(progress));
    expect(seen).toEqual([
      { finished: 0, total: 2, current: 'x' },
      { finished: 1, total: 2, current: 'y' },
      { finished: 2, total: 2, current: null },
    ]);
  });

  it('una lista vacía no llama a nada', async () => {
    let called = 0;
    const result = await runBatch([], async () => { called += 1; });
    expect(called).toBe(0);
    expect(result).toEqual({ done: [], failed: [] });
  });
});

describe('summarizeBatch', () => {
  const words = { doneOne: 'edición aplicada', doneMany: 'ediciones aplicadas' };
  it('todas bien', () => {
    expect(summarizeBatch({ done: [1, 2, 3], failed: [] }, words)).toBe('Listo: 3 ediciones aplicadas.');
    expect(summarizeBatch({ done: [1], failed: [] }, words)).toBe('Listo: 1 edición aplicada.');
  });
  it('mezcla: dice cuántas fallaron y que las demás siguieron', () => {
    const text = summarizeBatch({ done: [1, 2], failed: [{ item: 3, error: 'x' }] }, words);
    expect(text).toContain('2 ediciones aplicadas y 1 falló');
    expect(text).toContain('no frenaron');
  });
  it('ninguna salió bien', () => {
    expect(summarizeBatch({ done: [], failed: [{ item: 1, error: 'x' }, { item: 2, error: 'y' }] }, words))
      .toContain('No se pudo con ninguna: 2 fallaron');
  });
});

describe('selección y filtro por vendedor', () => {
  it('toggle no muta el original', () => {
    const base = new Set([1]);
    const withTwo = toggleSelection(base, 2);
    expect([...base]).toEqual([1]);
    expect([...withTwo].sort()).toEqual([1, 2]);
    expect([...toggleSelection(withTwo, 1)]).toEqual([2]);
  });
  it('tras recargar solo quedan elegidas las que siguen en la lista', () => {
    expect([...pruneSelection(new Set([1, 2, 3]), [2, 3, 9])].sort()).toEqual([2, 3]);
  });
  it('filtra por vendedor y «todos» no filtra', () => {
    const rows = [{ w: 'a' }, { w: 'b' }, { w: 'a' }, { w: null }];
    expect(filterByWorker(rows, 'a', row => row.w)).toHaveLength(2);
    expect(filterByWorker(rows, '', row => row.w)).toHaveLength(4);
  });
  it('lista vendedores sin repetir y en orden alfabético', () => {
    const rows = [{ id: 'w2', n: 'Zoila' }, { id: 'w1', n: 'Ana' }, { id: 'w2', n: 'Zoila' }, { id: null, n: 'x' }];
    expect(workerOptions(rows, row => row.id, row => row.n)).toEqual([{ id: 'w1', name: 'Ana' }, { id: 'w2', name: 'Zoila' }]);
  });
});
