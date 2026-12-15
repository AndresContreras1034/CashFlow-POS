import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkdayExport } from '../types/workforce';
import {
  backoffMs, configPaths, enqueue, findLatest, flushQueue, inventoryPaths, loadQueue, newestFile, pullFromFolder, saveQueue,
  signedContent, syncFileName, uploadPath, workdaySyncName, type FolderEntry, type SyncFolder,
} from './driveSync';

const memory = new Map<string, string>();
beforeEach(() => {
  memory.clear();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => { memory.set(key, value); },
    removeItem: (key: string) => { memory.delete(key); },
  });
});

const workday = (exportId: string, day = '2026-12-14', worker = 'w-1') => ({
  export_id: exportId, worker: { id: worker, name: 'Ana' }, shift: { opened_at: `${day}T08:00:00-05:00` },
}) as unknown as WorkdayExport;

/** Carpeta en memoria con la misma regla del contrato: lo que no termina en .json no cuenta. */
function fakeFolder(files: Record<string, string> = {}, fail?: () => Error | null): SyncFolder & { files: Record<string, string>; log: string[] } {
  const log: string[] = [];
  const key = (path: string[], name: string) => [...path, name].join('/');
  return {
    files, log,
    async list(path) {
      const prefix = path.length ? `${path.join('/')}/` : '';
      return Object.keys(files).filter(k => k.startsWith(prefix) && !k.slice(prefix.length).includes('/'))
        .map(k => ({ name: k.slice(prefix.length), isDir: false, lastModified: 0, size: files[k].length }));
    },
    async read(path, name) { return files[key(path, name)]; },
    async write(path, name, content) {
      const error = fail?.();
      if (error) throw error;
      if (key(path, name) in files) return 'exists';
      log.push(`${key(path, name)}.part`);
      files[key(path, name)] = content;
      return 'created';
    },
  };
}

describe('nombres', () => {
  it('sigue el contrato Jornada_<vendedor>_<día>_<8 del export_id>.json', () => {
    expect(syncFileName('w-1', '2026-12-14', '0a1b2c3d-4e5f-6789')).toBe('Jornada_w-1_2026-12-14_0a1b2c3d.json');
    expect(workdaySyncName(workday('abcdef12-0000'))).toBe('Jornada_w-1_2026-12-14_abcdef12.json');
  });

  it('el mismo cierre da siempre el mismo nombre, así reenviar no duplica', () => {
    const a = workdaySyncName(workday('abcdef12-1'));
    expect(workdaySyncName(workday('abcdef12-1'))).toBe(a);
  });

  it('un ID raro no escapa de su carpeta', () => {
    expect(uploadPath('../x/y')).toEqual(['jornadas', '__x_y']);
    expect(syncFileName('a b', '2026-01-01', 'ZZ')).toBe('Jornada_a_b_2026-01-01_ZZ.json');
  });
});

describe('contenido firmado', () => {
  it('se sube el envoltorio exacto, sin tocar payload ni firma', () => {
    const file = { format: 'cashflow-signed-workday', format_version: 1, algorithm: 'ed25519', public_key: 'pk', signature: 'sig', payload: '{"a": 1,\n "b":2}' } as const;
    const text = signedContent({ ...file });
    expect(JSON.parse(text)).toEqual(file);
    expect(JSON.parse(text).payload).toBe(file.payload);
    expect(signedContent({ ...file })).toBe(text);
  });
});

describe('cola', () => {
  it('no duplica el mismo export_id', () => {
    const once = enqueue([], workday('abcdef12-1'));
    expect(enqueue(once, workday('abcdef12-1'))).toHaveLength(1);
    expect(enqueue(once, workday('abcdef12-2'))).toHaveLength(2);
  });

  it('sube a jornadas/<vendedor>/ y vacía la cola', async () => {
    saveQueue(enqueue([], workday('abcdef12-1')));
    const folder = fakeFolder();
    const result = await flushQueue(folder, async id => `{"id":"${id}"}`);
    expect(result.uploaded).toEqual(['Jornada_w-1_2026-12-14_abcdef12.json']);
    expect(folder.files['jornadas/w-1/Jornada_w-1_2026-12-14_abcdef12.json']).toBe('{"id":"abcdef12-1"}');
    expect(loadQueue()).toEqual([]);
  });

  it('sin red conserva el envío, cuenta el intento y espera antes de reintentar', async () => {
    saveQueue(enqueue([], workday('abcdef12-1')));
    const offline = fakeFolder({}, () => new Error('sin conexión'));
    const first = await flushQueue(offline, async () => 'x', { now: 1_000 });
    expect(first.failed[0].error).toBe('sin conexión');
    const [item] = loadQueue();
    expect(item).toMatchObject({ attempts: 1, lastError: 'sin conexión', nextAttemptAt: 1_000 + backoffMs(1) });

    const tooSoon = await flushQueue(fakeFolder(), async () => 'x', { now: 2_000 });
    expect(tooSoon.skipped).toBe(1);
    expect(loadQueue()).toHaveLength(1);

    const later = await flushQueue(fakeFolder(), async () => 'x', { now: 1_000 + backoffMs(1) });
    expect(later.uploaded).toHaveLength(1);
    expect(loadQueue()).toEqual([]);
  });

  it('el botón «sincronizar» ignora la espera, y un fallo no frena a los demás', async () => {
    saveQueue(enqueue(enqueue([], workday('aaaaaaaa-1')), workday('bbbbbbbb-1')));
    let calls = 0;
    const flaky = fakeFolder({}, () => (calls++ === 0 ? new Error('corte') : null));
    const result = await flushQueue(flaky, async () => 'x', { now: 0 });
    expect(result.failed).toHaveLength(1);
    expect(result.uploaded).toHaveLength(1);
    const forced = await flushQueue(fakeFolder(), async () => 'x', { force: true, now: 1 });
    expect(forced.uploaded).toEqual(['Jornada_w-1_2026-12-14_aaaaaaaa.json']);
    expect(loadQueue()).toEqual([]);
  });

  it('reenviar un cierre ya subido es seguro: no pisa el archivo', async () => {
    const folder = fakeFolder({ 'jornadas/w-1/Jornada_w-1_2026-12-14_abcdef12.json': 'original' });
    saveQueue(enqueue([], workday('abcdef12-1')));
    await flushQueue(folder, async () => 'otro');
    expect(folder.files['jornadas/w-1/Jornada_w-1_2026-12-14_abcdef12.json']).toBe('original');
    expect(loadQueue()).toEqual([]);
  });

  it('la espera crece y tiene tope', () => {
    expect(backoffMs(1)).toBe(30_000);
    expect(backoffMs(3)).toBe(120_000);
    expect(backoffMs(50)).toBe(3_600_000);
  });
});

describe('descarga', () => {
  const entry = (name: string, lastModified: number, isDir = false): FolderEntry => ({ name, isDir, lastModified, size: 1 });

  it('toma el Inventario más reciente y descarta .part y otros prefijos', () => {
    const list = [
      entry('Inventario_2026-12-10_08-00_a.json', 10), entry('Inventario_2026-12-12_08-00_a.json', 30),
      entry('Inventario_2026-12-13_08-00_a.json.part', 99), entry('Configuracion_x.json', 50), entry('Inventario_dir', 60, true),
    ];
    expect(newestFile(list, 'Inventario_')?.name).toBe('Inventario_2026-12-12_08-00_a.json');
  });

  it('busca primero en por_vendedor y luego en inventario/', () => {
    expect(inventoryPaths('w-1')).toEqual([['inventario', 'por_vendedor', 'w-1'], ['inventario']]);
    expect(configPaths('w-1')[0]).toEqual(['inventario', 'por_vendedor', 'w-1']);
  });

  it('ignora las carpetas archivo/ del PC: ni lista recursivo ni toma archivados', async () => {
    const folder = fakeFolder({
      'inventario/archivo/Inventario_2026-12-20_08-00_z.json': '{"snapshot_id":"viejo"}',
      'inventario/archivo/w-1/Inventario_2026-12-20_08-00_z.json': '{"snapshot_id":"viejo"}',
      'configuracion/w-1/archivo/Configuracion_2026-12-20_z.json': '{}',
      'inventario/Inventario_2026-12-10_08-00_a.json': '{"snapshot_id":"actual"}',
    });
    expect(inventoryPaths('w-1').concat(configPaths('w-1')).flat().includes('archivo')).toBe(false);
    expect(await findLatest(folder, inventoryPaths('w-1'), 'Inventario_')).toMatchObject({ name: 'Inventario_2026-12-10_08-00_a.json' });
    expect(await findLatest(folder, configPaths('w-1'), 'Configuracion_')).toBeNull();
  });

  const deps = (overrides = {}) => ({
    workerId: 'w-1',
    currentSnapshotId: async () => undefined as string | undefined,
    applyInventory: vi.fn(async () => ({ generatedOn: '2026-12-14', updated: 3 })),
    applySetup: vi.fn((text: string) => JSON.parse(text).worker.id === 'w-1'),
    ...overrides,
  });

  it('aplica el inventario nuevo y la configuración propia', async () => {
    const folder = fakeFolder({
      'inventario/Inventario_2026-12-14_a.json': JSON.stringify({ snapshot_id: 's2', products: [] }),
      'inventario/Configuracion_otro.json': JSON.stringify({ worker: { id: 'w-9' } }),
      'inventario/Configuracion_ana.json': JSON.stringify({ worker: { id: 'w-1' } }),
    });
    const d = deps();
    const result = await pullFromFolder(folder, d);
    expect(result).toMatchObject({ inventory: 'applied', snapshotId: 's2', setup: 'applied', errors: [] });
    expect(d.applyInventory).toHaveBeenCalledTimes(1);
  });

  it('con el mismo snapshot_id no vuelve a aplicar', async () => {
    const folder = fakeFolder({ 'inventario/Inventario_a.json': JSON.stringify({ snapshot_id: 's2' }) });
    const d = deps({ currentSnapshotId: async () => 's2' });
    expect((await pullFromFolder(folder, d)).inventory).toBe('unchanged');
    expect(d.applyInventory).not.toHaveBeenCalled();
  });

  it('prefiere el inventario por_vendedor', async () => {
    const folder = fakeFolder({
      'inventario/Inventario_general.json': JSON.stringify({ snapshot_id: 'general' }),
      'inventario/por_vendedor/w-1/Inventario_propio.json': JSON.stringify({ snapshot_id: 'propio' }),
    });
    expect((await pullFromFolder(folder, deps())).snapshotId).toBe('propio');
  });

  it('sin red o con un archivo dañado sigue con el último inventario', async () => {
    const broken = fakeFolder({ 'inventario/Inventario_a.json': '{no es json' });
    const r1 = await pullFromFolder(broken, deps());
    expect(r1.inventory).toBe('error');
    const offline: SyncFolder = { ...fakeFolder(), list: async () => { throw new Error('sin conexión'); } };
    const r2 = await pullFromFolder(offline, deps());
    expect(r2).toMatchObject({ inventory: 'error', setup: 'error' });
    expect(r2.errors).toHaveLength(2);
  });

  it('carpeta vacía: nada que aplicar, sin error', async () => {
    expect(await pullFromFolder(fakeFolder(), deps())).toMatchObject({ inventory: 'missing', setup: 'missing', errors: [] });
  });
});
