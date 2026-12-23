import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkdayExport } from '../types/workforce';
import {
  safeId, backoffMs, configPaths, contentKey, pickExistingDir, resolveUploadPath, stripDuplicateSuffix, uploadStatusText, enqueue, findLatest, flushQueue, inventoryPaths, loadQueue, newestFile, pullFromFolder, clearReadCache, saveQueue,
  signedContent, syncFileName, uploadPath, loadSyncState, recordSnapshotSeq, snapshotSeqOf, workdaySyncName, type FolderEntry, type SyncFolder,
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

const nameOf = (exportId: string) => workdaySyncName(workday(exportId));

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
  it('sigue el contrato Jornada_<vendedor>_<día>_<huella>.json', () => {
    expect(syncFileName('w-1', '2026-12-14', '0a1b2c3d-4e5f-6789')).toMatch(/^Jornada_w-1_2026-12-14_[0-9a-f]{8}\.json$/);
    expect(workdaySyncName(workday('abcdef12-0000'))).toBe(syncFileName('w-1', '2026-12-14', 'abcdef12-0000'));
  });

  it('dos cierres del mismo día no comparten nombre', () => {
    const first = workdaySyncName(workday('exp-shift-w-1-20261214-20261214100000'));
    const second = workdaySyncName(workday('exp-shift-w-1-20261214-20261214180000'));
    expect(first).not.toBe(second);
  });

  it('el mismo cierre da siempre el mismo nombre, así reenviar no duplica', () => {
    const a = workdaySyncName(workday('abcdef12-1'));
    expect(workdaySyncName(workday('abcdef12-1'))).toBe(a);
  });

  it('un ID raro no escapa de su carpeta', () => {
    expect(uploadPath('../x/y')).toEqual(['jornadas', '__x_y']);
    expect(syncFileName('a b', '2026-01-01', 'ZZ')).toMatch(/^Jornada_a_b_2026-01-01_[0-9a-f]{8}\.json$/);
  });
});

describe('correcciones de la auditoría', () => {
  const dir = (name: string): FolderEntry => ({ name, isDir: true, lastModified: 1, size: 0 });
  const open = (write: SyncFolder['write']): SyncFolder => ({
    list: async () => [dir('jornadas'), dir('w-1')], read: async () => '', write,
  });

  it('no pierde la jornada que se cierra mientras se sube otra', async () => {
    saveQueue(enqueue([], workday('aaaaaaaa-1')));
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const running = flushQueue(open(async () => { await gate; return 'created'; }), async () => '{}');
    await new Promise(resolve => setTimeout(resolve, 10));
    saveQueue(enqueue(loadQueue(), workday('bbbbbbbb-2')));
    release();
    await running;
    expect(loadQueue().map(item => item.exportId)).toEqual(['bbbbbbbb-2']);
  });

  it('dos envíos a la vez no escriben dos veces el mismo archivo', async () => {
    saveQueue(enqueue([], workday('aaaaaaaa-1')));
    const write = vi.fn(async () => 'created' as const);
    await Promise.all([1, 2].map(() => flushQueue(open(write), async () => '{}')));
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('nombra las carpetas igual que el PC', () => {
    expect(safeId('Iv\u00e1n \u00d1')).toBe('Iv_n__');
    expect(safeId('../x/y')).toBe('__x_y');
    expect(safeId('.a..b')).toBe('_a_b');
  });
});

describe('inventario atrasado', () => {
  const pull = (name: string, current: string | undefined) => {
    const applyInventory = vi.fn(async () => ({ generatedOn: '2026-12-10', updated: 1 }));
    const folder: SyncFolder = {
      list: async path => path.join('/') === 'inventario' ? [{ name, isDir: false, lastModified: 1, size: 1 }] : [],
      read: async () => '{"snapshot_id":"s"}',
      write: async () => 'created',
    };
    return pullFromFolder(folder, {
      workerId: 'w', applyInventory, applySetup: () => false,
      currentSnapshotId: async () => current,
      lastInventoryName: () => 'Inventario_2026-12-15_10-00.json',
    }).then(result => ({ result, applyInventory }));
  };

  it('no reemplaza a uno más nuevo', async () => {
    const { result, applyInventory } = await pull('Inventario_2026-12-14_06-00.json', 's');
    expect(result.inventory).toBe('unchanged');
    expect(applyInventory).not.toHaveBeenCalled();
  });

  it('sí aplica uno posterior, o cualquiera si el celular está vacío', async () => {
    expect((await pull('Inventario_2026-12-16_06-00.json', 's')).result.inventory).toBe('applied');
    expect((await pull('Inventario_2026-12-14_06-00.json', undefined)).result.inventory).toBe('applied');
  });
});

describe('H-08: snapshot_seq (el inventario viejo no pisa al nuevo)', () => {
  beforeEach(() => clearReadCache());
  const pull = (body: Record<string, unknown>, last: number | null, current: string | null = 's', name = 'Inventario_2026-12-23_06-00.json') => {
    const applyInventory = vi.fn(async () => ({ generatedOn: '2026-12-23', updated: 1 }));
    const folder: SyncFolder = {
      list: async path => path.join('/') === 'inventario' ? [{ name, isDir: false, lastModified: 1, size: 1 }] : [],
      read: async () => JSON.stringify({ snapshot_id: 'x', ...body }),
      write: async () => 'created',
    };
    return pullFromFolder(folder, {
      workerId: 'w', applyInventory, applySetup: () => false,
      currentSnapshotId: async () => current ?? undefined,
      lastSnapshotSeq: () => last,
    }).then(result => ({ result, applyInventory }));
  };

  it('lee el campo solo si es un entero seguro positivo', () => {
    expect(snapshotSeqOf({ snapshot_seq: 1766400123456 })).toBe(1766400123456);
    for (const bad of [0, -1, 1.5, '12', null, Number.NaN, 2 ** 60, undefined]) expect(snapshotSeqOf({ snapshot_seq: bad })).toBeNull();
    expect(snapshotSeqOf(null)).toBeNull();
    expect(snapshotSeqOf({})).toBeNull();
  });

  it('menor o igual al aplicado: no se aplica, aunque su nombre de archivo sea otro (más nuevo)', async () => {
    for (const seq of [100, 199, 200]) {
      const { result, applyInventory } = await pull({ snapshot_seq: seq }, 200, 's', 'Inventario_2026-12-23_10-00.json');
      expect(result.inventory).toBe('unchanged');
      expect(applyInventory).not.toHaveBeenCalled();
    }
  });

  it('mayor: se aplica y el resultado trae el número; sin numeración previa también', async () => {
    const first = await pull({ snapshot_seq: 201 }, 200);
    expect(first.result).toMatchObject({ inventory: 'applied', snapshotSeq: 201 });
    expect((await pull({ snapshot_seq: 5 }, null)).result.inventory).toBe('applied');
  });

  it('PC viejo (sin el campo): se aplica como hoy, también con numeración guardada', async () => {
    const { result, applyInventory } = await pull({}, 200);
    expect(result.inventory).toBe('applied');
    expect(result.snapshotSeq).toBeUndefined();
    expect(applyInventory).toHaveBeenCalledTimes(1);
  });

  it('con la base del celular vacía se aplica aunque sea «viejo» (no hay nada que pisar)', async () => {
    const { result } = await pull({ snapshot_seq: 100 }, 200, null);
    expect(result.inventory).toBe('applied');
  });

  it('recordSnapshotSeq guarda el mayor, global y por canal, y nunca baja', () => {
    recordSnapshotSeq('drive', { snapshot_seq: 300, generated_at: '2026-12-23T08:15:23.456Z' });
    recordSnapshotSeq('relay', { snapshot_seq: 250 });
    recordSnapshotSeq('drive', { snapshot_seq: 100 });
    recordSnapshotSeq('relay', {});
    expect(loadSyncState()).toMatchObject({ lastSnapshotSeq: 300, lastSnapshotSeqDrive: 300, lastSnapshotSeqRelay: 250, lastInventoryGeneratedAt: '2026-12-23T08:15:23.456Z' });
    recordSnapshotSeq('relay', { snapshot_seq: 400 });
    expect(loadSyncState()).toMatchObject({ lastSnapshotSeq: 400, lastSnapshotSeqDrive: 300, lastSnapshotSeqRelay: 400 });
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
    const result = await flushQueue(folder, async id => `{"id":"${id}"}`, { retryDelayMs: 0 });
    expect(result.uploaded).toEqual([nameOf('abcdef12-1')]);
    expect(folder.files[`jornadas/w-1/${nameOf('abcdef12-1')}`]).toBe('{"id":"abcdef12-1"}');
    expect(loadQueue()).toEqual([]);
  });

  it('sin red conserva el envío, cuenta el intento y espera antes de reintentar', async () => {
    saveQueue(enqueue([], workday('abcdef12-1')));
    const offline = fakeFolder({}, () => new Error('sin conexión'));
    const first = await flushQueue(offline, async () => 'x', { now: 1_000, retryDelayMs: 0 });
    expect(first.failed[0].error).toBe('sin conexión');
    const [item] = loadQueue();
    expect(item).toMatchObject({ attempts: 1, lastError: 'sin conexión', nextAttemptAt: 1_000 + backoffMs(1) });

    const tooSoon = await flushQueue(fakeFolder(), async () => 'x', { now: 2_000, retryDelayMs: 0 });
    expect(tooSoon.skipped).toBe(1);
    expect(loadQueue()).toHaveLength(1);

    const later = await flushQueue(fakeFolder(), async () => 'x', { now: 1_000 + backoffMs(1), retryDelayMs: 0 });
    expect(later.uploaded).toHaveLength(1);
    expect(loadQueue()).toEqual([]);
  });

  it('el botón «sincronizar» ignora la espera, y un fallo no frena a los demás', async () => {
    saveQueue(enqueue(enqueue([], workday('aaaaaaaa-1')), workday('bbbbbbbb-1')));
    let calls = 0;
    const flaky = fakeFolder({}, () => (calls++ === 0 ? new Error('corte') : null));
    const result = await flushQueue(flaky, async () => 'x', { now: 0, retryDelayMs: 0 });
    expect(result.failed).toHaveLength(1);
    expect(result.uploaded).toHaveLength(1);
    const forced = await flushQueue(fakeFolder(), async () => 'x', { force: true, now: 1, retryDelayMs: 0 });
    expect(forced.uploaded).toEqual([nameOf('aaaaaaaa-1')]);
    expect(loadQueue()).toEqual([]);
  });

  it('reenviar un cierre ya subido y idéntico es seguro: no pisa y se da por enviado', async () => {
    const folder = fakeFolder({ [`jornadas/w-1/${nameOf('abcdef12-1')}`]: 'igual' });
    saveQueue(enqueue([], workday('abcdef12-1')));
    const result = await flushQueue(folder, async () => 'igual', { retryDelayMs: 0 });
    expect(result.uploaded).toEqual([nameOf('abcdef12-1')]);
    expect(folder.files[`jornadas/w-1/${nameOf('abcdef12-1')}`]).toBe('igual');
    expect(loadQueue()).toEqual([]);
  });

  it('si el nombre ya lo ocupa un archivo distinto NO se da por enviado ni se pisa', async () => {
    const folder = fakeFolder({ [`jornadas/w-1/${nameOf('abcdef12-1')}`]: 'basura' });
    saveQueue(enqueue([], workday('abcdef12-1')));
    const result = await flushQueue(folder, async () => 'legitimo', { now: 1_000, retryDelayMs: 0 });
    expect(result.uploaded).toEqual([]);
    expect(result.failed[0].error).toMatch(/contenido es distinto/);
    expect(folder.files[`jornadas/w-1/${nameOf('abcdef12-1')}`]).toBe('basura');
    expect(loadQueue()).toHaveLength(1);
    expect(loadQueue()[0]).toMatchObject({ attempts: 1 });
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

  it('informa cuántos productos recibió (0 = inventario vacío)', async () => {
    const folder = fakeFolder({ 'inventario/Inventario_2026-12-14_a.json': JSON.stringify({ snapshot_id: 's2', products: [] }) });
    const vacio = await pullFromFolder(folder, deps({ applyInventory: vi.fn(async () => ({ generatedOn: '2026-12-14', updated: 0, received: 0 })) }));
    expect(vacio.inventoryProducts).toBe(0);
    const con = await pullFromFolder(folder, deps({ applyInventory: vi.fn(async () => ({ generatedOn: '2026-12-14', updated: 3, received: 5 })) }));
    expect(con.inventoryProducts).toBe(5);
    const viejo = await pullFromFolder(folder, deps());
    expect(viejo.inventoryProducts).toBe(3);
  });

  it('el mismo archivo ya aplicado no vuelve a aplicarse', async () => {
    const text = JSON.stringify({ snapshot_id: 's2' });
    const folder = fakeFolder({ 'inventario/Inventario_a.json': text });
    const d = deps({ currentSnapshotId: async () => 's2', lastInventoryKey: () => contentKey('Inventario_a.json', text) });
    expect((await pullFromFolder(folder, d)).inventory).toBe('unchanged');
    expect(d.applyInventory).not.toHaveBeenCalled();
  });

  it('un inventario nuevo con el MISMO snapshot_id (otro stock) sí se aplica', async () => {
    const before = JSON.stringify({ snapshot_id: 's2', products: [{ stock: 20 }] });
    const after = JSON.stringify({ snapshot_id: 's2', products: [{ stock: -13 }] });
    const folder = fakeFolder({ 'inventario/Inventario_2026-12-15_14-42.json': after });
    const d = deps({ currentSnapshotId: async () => 's2', lastInventoryKey: () => contentKey('Inventario_2026-12-15_14-14.json', before) });
    const result = await pullFromFolder(folder, d);
    expect(result).toMatchObject({ inventory: 'applied', inventoryName: 'Inventario_2026-12-15_14-42.json' });
    expect(d.applyInventory).toHaveBeenCalledTimes(1);
  });

  it('si la base del celular se vació (otro snapshot_id) vuelve a aplicar el mismo archivo', async () => {
    const text = JSON.stringify({ snapshot_id: 's2' });
    const folder = fakeFolder({ 'inventario/Inventario_a.json': text });
    const d = deps({ currentSnapshotId: async () => undefined, lastInventoryKey: () => contentKey('Inventario_a.json', text) });
    expect((await pullFromFolder(folder, d)).inventory).toBe('applied');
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

describe('carpeta del vendedor ya existente o duplicada', () => {
  const dir = (name: string, lastModified = 0): FolderEntry => ({ name, isDir: true, lastModified, size: 0 });

  /** Carpeta con directorios y un listado que puede llegar desactualizado las primeras veces. */
  function dirFolder(listings: FolderEntry[][]) {
    const written: string[][] = [];
    let call = 0;
    const folder: SyncFolder = {
      async list() { return listings[Math.min(call++, listings.length - 1)]; },
      async read() { return ''; },
      async write(path) { written.push(path); return 'created'; },
    };
    return { folder, written, calls: () => call };
  }

  it('quita el sufijo « (N)» solo al final', () => {
    expect(stripDuplicateSuffix('camilo.demo (1)')).toBe('camilo.demo');
    expect(stripDuplicateSuffix('camilo (2) demo')).toBe('camilo (2) demo');
  });

  it('elige el nombre exacto y, si no, la más antigua', () => {
    expect(pickExistingDir([dir('w-1 (1)', 5), dir('w-1', 9)], 'w-1')?.name).toBe('w-1');
    expect(pickExistingDir([dir('w-1 (2)', 9), dir('w-1 (1)', 5)], 'w-1')?.name).toBe('w-1 (1)');
    expect(pickExistingDir([dir('otro')], 'w-1')).toBeNull();
  });

  it('reutiliza la carpeta que ya existe sin crear otra', async () => {
    const { folder } = dirFolder([[dir('w-1')]]);
    expect(await resolveUploadPath(folder, ['jornadas', 'w-1'], 0)).toEqual(['jornadas', 'w-1']);
  });

  it('con duplicadas sube a la de nombre exacto', async () => {
    const { folder } = dirFolder([[dir('jornadas')], [dir('w-1 (1)', 1), dir('w-1', 2)]]);
    expect(await resolveUploadPath(folder, ['jornadas', 'w-1'], 0)).toEqual(['jornadas', 'w-1']);
  });

  it('solo conserva el nombre pedido si de verdad no existe', async () => {
    const { folder } = dirFolder([[dir('jornadas')], []]);
    expect(await resolveUploadPath(folder, ['jornadas', 'w-1'], 0)).toEqual(['jornadas', 'w-1']);
  });

  it('flushQueue sube directo, sin listar carpetas antes (el script resuelve el nombre)', async () => {
    saveQueue(enqueue([], workday('abcdef12-1')));
    const { folder, written, calls } = dirFolder([[dir('jornadas')], [dir('w-1 (1)', 3)]]);
    await flushQueue(folder, async () => 'x', { retryDelayMs: 0 });
    expect(written).toEqual([['jornadas', 'w-1']]);
    expect(calls()).toBe(0);
  });

  it('findLatest no vuelve a bajar un archivo que Drive informa igual (misma fecha y tamaño)', async () => {
    clearReadCache();
    let reads = 0;
    let stamp = 1000;
    const folder: SyncFolder = {
      async list() { return [{ name: 'Inventario_2026-12-21_10-00.json', isDir: false, lastModified: stamp, size: 5 }]; },
      async read() { reads += 1; return `{"v":${reads}}`; },
      async write() { return 'created'; },
    };
    expect((await findLatest(folder, [['inventario']], 'Inventario_'))?.content).toBe('{"v":1}');
    expect((await findLatest(folder, [['inventario']], 'Inventario_'))?.content).toBe('{"v":1}');
    expect(reads).toBe(1);
    stamp = 2000; // el PC lo reescribió en el mismo minuto
    expect((await findLatest(folder, [['inventario']], 'Inventario_'))?.content).toBe('{"v":2}');
    expect(reads).toBe(2);
  });
});

describe('texto de estado de la subida', () => {
  it('no afirma que llegó al PC y explica el Wi-Fi de Drive', () => {
    const status = uploadStatusText({ lastUploadAt: '2026-12-15T10:00:00Z', lastUploadFile: 'a.json' }, 0)!;
    expect(status.text).toBe('Guardado en Drive; llegará al PC cuando Drive suba el archivo.');
    expect(status.hint).toContain('Drive > Ajustes > Uso de datos');
  });
  it('sin subidas no dice nada y con cola avisa lo pendiente', () => {
    expect(uploadStatusText({ lastUploadAt: null, lastUploadFile: null }, 0)).toBeNull();
    expect(uploadStatusText({ lastUploadAt: null, lastUploadFile: null }, 2)!.text).toContain('2 jornada');
  });
});
